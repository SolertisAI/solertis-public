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

const SsrfValidator = require('../services/SsrfValidator');
const defaultCrypto = require('../lib/crypto');
const defaultSupabase = require('../lib/supabase');
const defaultLogger = require('../lib/logger');

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 30000;
const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_RESET_TIMEOUT_MS = 60000;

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

    try {
      const response = await this.fetchImpl(effectiveUrl.toString(), {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(payload ?? {}),
        signal: controller.signal,
        redirect: 'manual',
      });

      // Bloquear redirecciones 3xx para evitar bypass SSRF vía Location -> IP interna
      if (response.status >= 300 && response.status < 400) {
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
        const text = typeof response.text === 'function' ? await response.text().catch(() => '') : '';
        const err = Object.assign(
          new Error(`HTTP ${response.status}: ${String(text).slice(0, 200)}`),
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

      this._recordSuccess(circuitKey);

      if (typeof response.json === 'function') {
        try {
          return await response.json();
        } catch {
          return typeof response.text === 'function' ? await response.text().catch(() => ({})) : {};
        }
      }
      return {};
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
