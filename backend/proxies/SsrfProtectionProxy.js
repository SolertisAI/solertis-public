'use strict';

/**
 * @file SsrfProtectionProxy.js
 * @description Protection Proxy unificado anti-SSRF con Circuit Breaker por host/nodo
 *   y auditoría persistente en `mcp_security_audit_log`.
 *
 * Contratos armonizados (Plan_Implementacion_Refactorizacion.md §1.2):
 *   - `validateSafeUrl(rawUrl)` — CU03 / CU12
 *   - `executeSafePost(rawUrl, payload, options)` — CU09 (timeout, redirect manual, circuit breaker, audit log)
 *   - `invokeExternalTool(toolConfig, args, context)` — CU12 (descifrado seguro de headers + executeSafePost)
 *
 * Referencias:
 *   - D_Componentes_Global_Refactorizado.md (§3–§5)
 *   - Refactor CU09.md (§3–§5)
 *   - Refactor CU12.md (§2–§3)
 *   - supabase/migrations/20261122_phase1a_expand_tables_and_columns.sql (`mcp_security_audit_log`)
 */

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');

const SsrfValidator = require('../services/SsrfValidator');
const defaultCrypto = require('../lib/crypto');
const defaultSupabase = require('../lib/supabase');
const defaultLogger = require('../lib/logger');

const NATIVE_FETCH = globalThis.fetch;

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 30000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_RESET_TIMEOUT_MS = 60000;

function createTooLargeError(maxBytes) {
  const err = new Error(`La respuesta externa excede el límite permitido (${maxBytes} bytes)`);
  err.statusCode = 502;
  err.code = 'MCP_RESPONSE_TOO_LARGE';
  return err;
}

const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
]);

class CircuitBreakerOpenError extends Error {
  constructor(circuitKey, retryAfterMs) {
    super(`Circuit breaker OPEN para destino externo (${circuitKey}). Reintentar en ${Math.ceil(retryAfterMs / 1000)}s`);
    this.name = 'CircuitBreakerOpenError';
    this.code = 'CIRCUIT_BREAKER_OPEN';
    this.statusCode = 503;
    this.circuitKey = circuitKey;
    this.retryAfterMs = retryAfterMs;
  }
}

class SsrfProtectionProxy {
  /**
   * @param {object} [options]
   * @param {SsrfValidator} [options.validator]
   * @param {object} [options.supabaseClient]
   * @param {object} [options.cryptoService]
   * @param {object} [options.logger]
   * @param {Function} [options.fetchImpl]
   * @param {number} [options.defaultTimeoutMs=30000]
   * @param {number} [options.maxTimeoutMs=30000]
   * @param {number} [options.failureThreshold=5]
   * @param {number} [options.resetTimeoutMs=60000]
   */
  constructor(options = {}) {
    this.validator = options.validator || SsrfValidator.defaultInstance;
    this.supabase = options.supabaseClient || defaultSupabase;
    this.crypto = options.cryptoService || defaultCrypto;
    this.logger = options.logger || defaultLogger;
    this._hasExplicitFetchImpl = Boolean(options.fetchImpl);
    this._lookupImpl = options.lookupImpl || null;
    this.fetchImpl = options.fetchImpl || ((...args) => globalThis.fetch(...args));

    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxTimeoutMs = options.maxTimeoutMs ?? MAX_TIMEOUT_MS;
    this.failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.resetTimeoutMs = options.resetTimeoutMs ?? DEFAULT_RESET_TIMEOUT_MS;

    /**
     * Estado del Circuit Breaker por clave (host o mcpNodeId).
     * @type {Map<string, { state: 'CLOSED'|'OPEN'|'HALF_OPEN', failures: number, openedAt: number|null }>}
     */
    this._circuits = new Map();
  }

  /**
   * Valida que una URL sea segura contra ataques SSRF (CU03 / CU12).
   *
   * @param {string} rawUrl
   * @param {object} [auditContext] - contexto opcional para registrar bloqueos
   * @returns {Promise<URL>}
   * @throws {SsrfValidator.SsrfValidationError}
   */
  async validateSafeUrl(rawUrl, auditContext = null) {
    try {
      return await this.validator.validateUrl(rawUrl);
    } catch (err) {
      if (auditContext) {
        await this._recordSecurityAudit({
          ...auditContext,
          eventType: 'ssrf_blocked',
          blockedReason: err.message,
          targetUrl: rawUrl,
        });
      }
      throw err;
    }
  }

  /**
   * Ejecuta un HTTP POST protegido contra SSRF, redirects inseguros y timeouts,
   * con Circuit Breaker por host/nodo y auditoría en `mcp_security_audit_log` (CU09).
   *
   * @param {string} rawUrl
   * @param {object} payload
   * @param {object} [options]
   * @param {number} [options.timeoutMs]
   * @param {object} [options.headers]
   * @param {string} [options.circuitKey]
   * @param {string} [options.mcpNodeId]
   * @param {string} [options.ragId]
   * @param {string} [options.userId]
   * @param {string} [options.sessionId]
   * @param {string} [options.ipAddress]
   * @param {string} [options.toolName]
   * @param {object} [options.metadata]
   * @returns {Promise<any>}
   */
  async executeSafePost(rawUrl, payload, options = {}) {
    let parsedUrl;
    try {
      parsedUrl = await this.validator.validateUrl(rawUrl);
    } catch (err) {
      await this._recordSecurityAudit({
        ragId: options.ragId,
        userId: options.userId,
        sessionId: options.sessionId,
        ipAddress: options.ipAddress,
        eventType: 'ssrf_blocked',
        blockedReason: err.message,
        targetUrl: rawUrl,
        metadata: {
          ...(options.metadata || {}),
          tool_name: options.toolName || null,
          mcp_node_id: options.mcpNodeId || null,
        },
      });
      throw err;
    }

    const effectiveUrl = parsedUrl instanceof URL ? parsedUrl : new URL(rawUrl);
    const circuitKey = options.circuitKey || options.mcpNodeId || effectiveUrl.host;
    await this._assertCircuitClosed(circuitKey, rawUrl, options);

    const timeoutMs = Math.min(
      Math.max(Number(options.timeoutMs) || this.defaultTimeoutMs, 100),
      this.maxTimeoutMs
    );

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timeoutId.unref === 'function') {
      timeoutId.unref();
    }

    const sanitizedHeaders = this._sanitizeHeaders(options.headers);
    const requestHeaders = {
      'Content-Type': 'application/json',
      ...sanitizedHeaders,
    };

    const bodyPayload = JSON.stringify(payload ?? {});
    const usePinnedHttp = !this._hasExplicitFetchImpl && globalThis.fetch === NATIVE_FETCH;

    try {
      const response = usePinnedHttp
        ? await this._pinnedHttpRequest(effectiveUrl, {
          method: 'POST',
          headers: requestHeaders,
          body: bodyPayload,
          signal: controller.signal,
          lookupImpl: this._lookupImpl,
        })
        : await this.fetchImpl(effectiveUrl.toString(), {
          method: 'POST',
          headers: requestHeaders,
          body: bodyPayload,
          signal: controller.signal,
          redirect: 'manual',
        });

      // Bloquear redirecciones 3xx para evitar bypass SSRF vía Location -> IP interna
      if (response.status >= 300 && response.status < 400) {
        if (response._stream && typeof response._stream.destroy === 'function') {
          response._stream.destroy();
        }
        const location = response.headers?.get?.('location') || '';
        const reason = `Redirección HTTP ${response.status} bloqueada por política anti-SSRF${location ? ` (${location})` : ''}`;
        this._recordFailure(circuitKey);
        await this._recordSecurityAudit({
          ragId: options.ragId,
          userId: options.userId,
          sessionId: options.sessionId,
          ipAddress: options.ipAddress,
          eventType: 'ssrf_blocked',
          blockedReason: reason,
          targetUrl: rawUrl,
          metadata: {
            ...(options.metadata || {}),
            redirect_status: response.status,
            redirect_location: location || null,
            tool_name: options.toolName || null,
            mcp_node_id: options.mcpNodeId || null,
          },
        });
        throw new SsrfValidator.SsrfValidationError(reason, 400);
      }

      if (!response.ok) {
        let errorText = '';
        try {
          const errBody = await this._readBoundedBody(response, 4096);
          errorText = typeof errBody === 'string' ? errBody : JSON.stringify(errBody ?? '');
        } catch {
          if (response._stream && typeof response._stream.destroy === 'function') {
            response._stream.destroy();
          }
          errorText = '';
        }
        const err = Object.assign(
          new Error(`HTTP ${response.status}: ${String(errorText).slice(0, 200)}`),
          { statusCode: 502, httpStatus: response.status }
        );
        this._recordFailure(circuitKey);
        await this._recordSecurityAudit({
          ragId: options.ragId,
          userId: options.userId,
          sessionId: options.sessionId,
          ipAddress: options.ipAddress,
          eventType: 'other',
          blockedReason: err.message,
          targetUrl: rawUrl,
          metadata: {
            ...(options.metadata || {}),
            http_status: response.status,
            circuit_key: circuitKey,
            tool_name: options.toolName || null,
            mcp_node_id: options.mcpNodeId || null,
          },
        });
        throw err;
      }

      let parsedResult;
      try {
        parsedResult = await this._readBoundedBody(response, MAX_RESPONSE_BYTES);
      } catch (readErr) {
        if (readErr.code === 'MCP_RESPONSE_TOO_LARGE') {
          this._recordFailure(circuitKey);
          await this._recordSecurityAudit({
            ragId: options.ragId,
            userId: options.userId,
            sessionId: options.sessionId,
            ipAddress: options.ipAddress,
            eventType: 'other',
            blockedReason: readErr.message,
            targetUrl: rawUrl,
            metadata: {
              ...(options.metadata || {}),
              code: readErr.code,
              max_bytes: MAX_RESPONSE_BYTES,
              circuit_key: circuitKey,
              tool_name: options.toolName || null,
              mcp_node_id: options.mcpNodeId || null,
            },
          });
        }
        throw readErr;
      }

      this._recordSuccess(circuitKey);
      return parsedResult;
    } catch (err) {
      if (err instanceof SsrfValidator.SsrfValidationError || err.statusCode === 502) {
        throw err;
      }

      const isTimeout = err.name === 'AbortError' || err.code === 'ABORT_ERR';
      this._recordFailure(circuitKey);

      if (isTimeout) {
        const timeoutErr = Object.assign(
          new Error(`Timeout al invocar endpoint externo tras ${timeoutMs}ms`),
          { statusCode: 504, code: 'TOOL_TIMEOUT' }
        );
        await this._recordSecurityAudit({
          ragId: options.ragId,
          userId: options.userId,
          sessionId: options.sessionId,
          ipAddress: options.ipAddress,
          eventType: 'tool_timeout',
          blockedReason: timeoutErr.message,
          targetUrl: rawUrl,
          metadata: {
            ...(options.metadata || {}),
            timeout_ms: timeoutMs,
            circuit_key: circuitKey,
            tool_name: options.toolName || null,
            mcp_node_id: options.mcpNodeId || null,
          },
        });
        throw timeoutErr;
      }

      await this._recordSecurityAudit({
        ragId: options.ragId,
        userId: options.userId,
        sessionId: options.sessionId,
        ipAddress: options.ipAddress,
        eventType: 'other',
        blockedReason: String(err.message || 'Network error').slice(0, 500),
        targetUrl: rawUrl,
        metadata: {
          ...(options.metadata || {}),
          circuit_key: circuitKey,
          tool_name: options.toolName || null,
          mcp_node_id: options.mcpNodeId || null,
        },
      });
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Invoca una herramienta externa configurada en `tools` (CU12):
   * valida URL, descifra `headers_enc` (o lee `headers` legado), sanea cabeceras
   * y delega en `executeSafePost` con circuit breaker y auditoría.
   *
   * @param {object} toolConfig - `{ mcp_url, endpoint_url, url, headers_enc, headers, timeout_ms, id, name }`
   * @param {object} args - payload de entrada para la herramienta
   * @param {object} [context] - `{ ragId, userId, sessionId, ipAddress, metadata }`
   * @returns {Promise<any>}
   */
  async invokeExternalTool(toolConfig, args, context = {}) {
    if (!toolConfig || typeof toolConfig !== 'object') {
      throw new SsrfValidator.SsrfValidationError('Configuración de herramienta externa inválida');
    }

    const targetUrl = toolConfig.mcp_url || toolConfig.endpoint_url || toolConfig.url;
    const resolvedHeaders = this._resolveToolHeaders(toolConfig);

    return this.executeSafePost(targetUrl, args, {
      headers: resolvedHeaders,
      timeoutMs: toolConfig.timeout_ms,
      circuitKey: toolConfig.id ? `tool:${toolConfig.id}` : undefined,
      ragId: context.ragId || toolConfig.rag_id || null,
      userId: context.userId || null,
      sessionId: context.sessionId || null,
      ipAddress: context.ipAddress || null,
      toolName: toolConfig.name || context.toolName || null,
      metadata: {
        ...(context.metadata || {}),
        tool_id: toolConfig.id || null,
      },
    });
  }

  /**
   * Obtiene el estado actual del circuit breaker para inspección/tests.
   *
   * @param {string} circuitKey
   * @returns {{ state: string, failures: number, openedAt: number|null }}
   */
  getCircuitState(circuitKey) {
    return this._circuits.get(circuitKey) || { state: 'CLOSED', failures: 0, openedAt: null };
  }

  /**
   * Reinicia el estado del circuit breaker (útil en tests o recuperación manual).
   *
   * @param {string} [circuitKey]
   */
  resetCircuit(circuitKey) {
    if (circuitKey) {
      this._circuits.delete(circuitKey);
    } else {
      this._circuits.clear();
    }
  }

  /**
   * Ejecuta una petición HTTP/HTTPS nativa con DNS pinning y validación anti-SSRF
   * justo antes de abrir el socket TCP/TLS, preservando SNI TLS y header Host.
   *
   * @param {URL} effectiveUrl
   * @param {object} reqOpts
   * @returns {Promise<{ status: number, ok: boolean, headers: { get: Function }, _stream: object }>}
   */
  _pinnedHttpRequest(effectiveUrl, { method = 'POST', headers = {}, body = '', signal = null, lookupImpl = null } = {}) {
    const isHttps = effectiveUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const baseLookup = lookupImpl || dns.lookup;
    const cleanHost = effectiveUrl.hostname.replace(/^\[|\]$/g, '');

    if (net.isIP(cleanHost) && this.validator.isPrivateIp(cleanHost)) {
      return Promise.reject(
        new SsrfValidator.SsrfValidationError(`SSRF bloqueado: IP no-unicast (${cleanHost})`)
      );
    }

    const customLookup = (hostname, lookupOpts, cb) => {
      let opts = lookupOpts;
      let callback = cb;
      if (typeof lookupOpts === 'function') {
        callback = lookupOpts;
        opts = {};
      }
      const wantAll = Boolean(opts && opts.all);

      const handleResults = (err, results, family) => {
        if (err) {
          callback(err);
          return;
        }
        const entries = Array.isArray(results)
          ? results.map((r) => (typeof r === 'string'
            ? { address: r, family: net.isIPv6(r) ? 6 : 4 }
            : { address: r.address, family: r.family || (net.isIPv6(r.address) ? 6 : 4) }))
          : [{ address: results, family: family || (net.isIPv6(results) ? 6 : 4) }];

        if (entries.length === 0) {
          callback(new SsrfValidator.SsrfValidationError(`Respuesta DNS vacía para host: ${hostname}`));
          return;
        }

        for (const entry of entries) {
          if (this.validator.isPrivateIp(entry.address)) {
            callback(
              new SsrfValidator.SsrfValidationError(
                `SSRF bloqueado (DNS pinning): IP privada/reservada detectada para host ${hostname} (${entry.address})`
              )
            );
            return;
          }
        }

        if (wantAll) {
          callback(null, entries);
        } else {
          callback(null, entries[0].address, entries[0].family);
        }
      };

      try {
        const maybePromise = baseLookup(hostname, { all: true, verbatim: true }, handleResults);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (res) => handleResults(null, res),
            (err) => handleResults(err)
          );
        }
      } catch (err) {
        callback(err);
      }
    };

    const bodyBuffer = body !== undefined && body !== null
      ? (Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'))
      : null;

    const reqHeaders = {
      ...headers,
      Host: effectiveUrl.host,
    };
    if (bodyBuffer) {
      reqHeaders['Content-Length'] = bodyBuffer.byteLength;
    }

    const requestOptions = {
      protocol: effectiveUrl.protocol,
      hostname: cleanHost,
      port: effectiveUrl.port || (isHttps ? 443 : 80),
      path: `${effectiveUrl.pathname || '/'}${effectiveUrl.search || ''}`,
      method,
      headers: reqHeaders,
      lookup: customLookup,
      ...(signal ? { signal } : {}),
      ...(isHttps && !net.isIP(cleanHost) ? { servername: cleanHost } : {}),
    };

    return new Promise((resolve, reject) => {
      const req = transport.request(requestOptions, (res) => {
        const status = res.statusCode || 0;
        resolve({
          status,
          ok: status >= 200 && status < 300,
          headers: {
            get: (name) => {
              const val = res.headers[String(name || '').toLowerCase()];
              if (Array.isArray(val)) return val.join(', ');
              return val === undefined ? null : String(val);
            },
          },
          _stream: res,
        });
      });

      req.on('error', reject);
      if (bodyBuffer && bodyBuffer.byteLength > 0) {
        req.write(bodyBuffer);
      }
      req.end();
    });
  }

  /**
   * Lee y parsea el cuerpo de la respuesta de forma acotada (maxBytes = 2 MiB),
   * soportando: (a) node:http.IncomingMessage, (b) Web ReadableStream y
   * (c) fallback acotado para mocks planos sin stream.
   *
   * @param {object} response
   * @param {number} [maxBytes=MAX_RESPONSE_BYTES]
   * @returns {Promise<any>}
   */
  async _readBoundedBody(response, maxBytes = MAX_RESPONSE_BYTES) {
    const parseTextOrJson = (str) => {
      if (!str) return {};
      try {
        return JSON.parse(str);
      } catch {
        return str;
      }
    };

    // Modo (a): node:http.IncomingMessage / Node Readable stream
    const nodeStream = response && response._stream;
    if (nodeStream && typeof nodeStream.on === 'function' && typeof nodeStream.destroy === 'function') {
      const rawText = await new Promise((resolve, reject) => {
        const chunks = [];
        let totalBytes = 0;
        let settled = false;

        nodeStream.on('data', (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > maxBytes) {
            settled = true;
            nodeStream.destroy();
            reject(createTooLargeError(maxBytes));
            return;
          }
          chunks.push(buf);
        });

        nodeStream.on('end', () => {
          if (settled) return;
          settled = true;
          resolve(Buffer.concat(chunks).toString('utf8'));
        });

        nodeStream.on('error', (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        });

        nodeStream.on('close', () => {
          if (!settled && !nodeStream.complete) {
            settled = true;
            reject(
              Object.assign(new Error('Conexión HTTP cerrada abruptamente antes de completar la respuesta'), {
                statusCode: 502,
                code: 'MCP_STREAM_ABORTED',
              })
            );
          }
        });
      });

      return parseTextOrJson(rawText);
    }

    // Modo (b): Web ReadableStream (fetch nativo o Response mockeado con stream)
    if (response && response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          const buf = Buffer.isBuffer(value)
            ? value
            : Buffer.from(value.buffer || value, value.byteOffset || 0, value.byteLength);
          totalBytes += buf.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw createTooLargeError(maxBytes);
          }
          chunks.push(buf);
        }
      } finally {
        if (typeof reader.releaseLock === 'function') {
          try { reader.releaseLock(); } catch { /* ignore */ }
        }
      }

      return parseTextOrJson(Buffer.concat(chunks).toString('utf8'));
    }

    // Modo (c): fallback acotado para mocks planos sin response.body
    if (response && typeof response.text === 'function' && typeof response.json !== 'function') {
      const str = String(await response.text());
      if (Buffer.byteLength(str, 'utf8') > maxBytes) {
        throw createTooLargeError(maxBytes);
      }
      return parseTextOrJson(str);
    }

    if (response && typeof response.json === 'function') {
      let data;
      try {
        data = await response.json();
      } catch {
        if (typeof response.text === 'function') {
          const fallbackStr = String(await response.text().catch(() => ''));
          if (Buffer.byteLength(fallbackStr, 'utf8') > maxBytes) {
            throw createTooLargeError(maxBytes);
          }
          return fallbackStr || {};
        }
        return {};
      }
      const serialized = typeof data === 'string' ? data : JSON.stringify(data ?? '');
      if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
        throw createTooLargeError(maxBytes);
      }
      return data;
    }

    if (response && typeof response.text === 'function') {
      const str = String(await response.text());
      if (Buffer.byteLength(str, 'utf8') > maxBytes) {
        throw createTooLargeError(maxBytes);
      }
      return parseTextOrJson(str);
    }

    return {};
  }

  /**
   * Descifra `headers_enc` (AES-256-GCM) o usa `headers` (dual-read Expand-and-Contract).
   */
  _resolveToolHeaders(toolConfig) {
    if (toolConfig.headers_enc) {
      const decrypted = this.crypto.decrypt(toolConfig.headers_enc);
      const parsed = JSON.parse(decrypted);
      return parsed && typeof parsed === 'object' ? parsed : {};
    }

    if (toolConfig.headers) {
      if (typeof toolConfig.headers === 'string') {
        const parsed = JSON.parse(toolConfig.headers);
        return parsed && typeof parsed === 'object' ? parsed : {};
      }
      if (typeof toolConfig.headers === 'object') {
        return { ...toolConfig.headers };
      }
    }

    return {};
  }

  /**
   * Elimina headers hop-by-hop o peligrosos y fuerza valores string sin CRLF.
   */
  _sanitizeHeaders(headers) {
    if (!headers || typeof headers !== 'object') return {};
    const clean = {};
    for (const [key, value] of Object.entries(headers)) {
      if (!key || value === undefined || value === null) continue;
      const lower = String(key).trim().toLowerCase();
      if (FORBIDDEN_HEADERS.has(lower)) continue;
      const strVal = String(value).replace(/[\r\n]/g, '');
      clean[key.trim()] = strVal;
    }
    return clean;
  }

  /**
   * Verifica el estado del Circuit Breaker antes de emitir una petición saliente.
   */
  async _assertCircuitClosed(circuitKey, rawUrl, options) {
    const entry = this._circuits.get(circuitKey);
    if (!entry || entry.state !== 'OPEN') return;

    const elapsed = Date.now() - (entry.openedAt || 0);
    if (elapsed >= this.resetTimeoutMs) {
      entry.state = 'HALF_OPEN';
      return;
    }

    const retryAfterMs = this.resetTimeoutMs - elapsed;
    const err = new CircuitBreakerOpenError(circuitKey, retryAfterMs);

    await this._recordSecurityAudit({
      ragId: options.ragId,
      userId: options.userId,
      sessionId: options.sessionId,
      ipAddress: options.ipAddress,
      eventType: 'other',
      blockedReason: err.message,
      targetUrl: rawUrl,
      metadata: {
        ...(options.metadata || {}),
        circuit_key: circuitKey,
        circuit_state: 'OPEN',
        retry_after_ms: retryAfterMs,
        tool_name: options.toolName || null,
        mcp_node_id: options.mcpNodeId || null,
      },
    });

    throw err;
  }

  _recordFailure(circuitKey) {
    const current = this._circuits.get(circuitKey) || {
      state: 'CLOSED',
      failures: 0,
      openedAt: null,
    };

    current.failures += 1;
    if (current.state === 'HALF_OPEN' || current.failures >= this.failureThreshold) {
      current.state = 'OPEN';
      current.openedAt = Date.now();
    }
    this._circuits.set(circuitKey, current);
  }

  _recordSuccess(circuitKey) {
    this._circuits.set(circuitKey, {
      state: 'CLOSED',
      failures: 0,
      openedAt: null,
    });
  }

  /**
   * Registra incidentes de seguridad/red en `mcp_security_audit_log`.
   * Columnas alineadas con `20261122_phase1a_expand_tables_and_columns.sql`.
   */
  async _recordSecurityAudit({
    ragId = null,
    userId = null,
    sessionId = null,
    eventType = 'other',
    blockedReason = 'Security policy violation',
    targetUrl = null,
    ipAddress = null,
    metadata = {},
  }) {
    try {
      const { error } = await this.supabase
        .from('mcp_security_audit_log')
        .insert({
          rag_id: ragId || null,
          user_id: userId || null,
          session_id: sessionId || null,
          event_type: eventType,
          blocked_reason: String(blockedReason).slice(0, 1000),
          target_url: targetUrl ? String(targetUrl).slice(0, 2000) : null,
          ip_address: ipAddress || null,
          metadata: metadata || {},
        });

      if (error) {
        this.logger.warn(
          { err: error, eventType, targetUrl },
          '[SsrfProtectionProxy] No se pudo persistir auditoría en mcp_security_audit_log'
        );
      }
    } catch (err) {
      this.logger.warn(
        { err, eventType, targetUrl },
        '[SsrfProtectionProxy] Excepción al persistir auditoría en mcp_security_audit_log'
      );
    }
  }
}

const ssrfProtectionProxy = new SsrfProtectionProxy();

module.exports = {
  SsrfProtectionProxy,
  ssrfProtectionProxy,
  CircuitBreakerOpenError,
};
