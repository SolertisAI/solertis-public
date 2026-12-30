'use strict';

/**
 * @file mcpSessionContext.js
 * @description Contexto de sesión MCP (CU12):
 * 1. Preserva `AsyncLocalStorage` para propagar `{ sessionId, ragId, callerUserId, apiKeyId }`
 *    a través de los servicios sin alterar firmas legadas.
 * 2. Externaliza los metadatos de sesión MCP en `RedisCache` (TTL distribuido) y en la tabla
 *    durable `mcp_sessions` de PostgreSQL (`20261122_phase1a_expand_tables_and_columns.sql`),
 *    manteniendo únicamente la referencia al socket/transport SSE activo en la instancia local.
 */

const os = require('node:os');
const { AsyncLocalStorage } = require('node:async_hooks');
const { redisCache: defaultRedisCache } = require('./redisCache');
const defaultSupabase = require('./supabase');
const defaultLogger = require('./logger');

const SESSION_TTL_SECONDS = 15 * 60; // 15 minutos
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const HEARTBEAT_THROTTLE_MS = 60 * 1000;
const REDIS_PREFIX = 'mcp:session:';

const DEFAULT_INSTANCE_ID =
  process.env.RENDER_INSTANCE_ID ||
  process.env.RAILWAY_REPLICA_ID ||
  `${os.hostname()}-${process.pid}`;

class McpSessionStore {
  /**
   * @param {object} [options]
   * @param {object} [options.redisCache]
   * @param {object} [options.supabaseClient]
   * @param {object} [options.logger]
   * @param {string} [options.instanceId]
   * @param {number} [options.ttlSeconds]
   */
  constructor(options = {}) {
    this.als = new AsyncLocalStorage();
    this.redisCache = options.redisCache || defaultRedisCache;
    this.supabase = options.supabaseClient || defaultSupabase;
    this.logger = options.logger || defaultLogger;
    this.instanceId = options.instanceId || DEFAULT_INSTANCE_ID;
    this.ttlSeconds = options.ttlSeconds || SESSION_TTL_SECONDS;
    this.ttlMs = this.ttlSeconds * 1000;

    /**
     * Referencias locales solo para sockets SSE activos en este proceso:
     * sessionId → { transport, server, ragId, userId, apiKeyId, lastSeen, lastDbHeartbeat, lastRedisHeartbeat }
     * @type {Map<string, object>}
     */
    this._localTransports = new Map();
  }

  // ── AsyncLocalStorage delegation (retrocompatible 100%) ──────────────────

  run(store, callback, ...args) {
    return this.als.run(store, callback, ...args);
  }

  getStore() {
    return this.als.getStore();
  }

  enterWith(store) {
    return this.als.enterWith(store);
  }

  exit(callback, ...args) {
    return this.als.exit(callback, ...args);
  }

  disable() {
    return this.als.disable();
  }

  // ── Distributed Session Management (RedisCache + mcp_sessions) ───────────

  _cacheKey(sessionId) {
    return `${REDIS_PREFIX}${sessionId}`;
  }

  /**
   * Registra una sesión MCP en memoria local (solo transport SSE), en `RedisCache`
   * y en la tabla `mcp_sessions` (PostgreSQL).
   *
   * @param {object} params
   * @param {string} params.sessionId
   * @param {string} params.ragId
   * @param {string|null} [params.userId]
   * @param {string|null} [params.apiKeyId]
   * @param {object} [params.transport]
   * @param {object} [params.server]
   * @param {'sse'|'streamable_http'} [params.transportType='sse']
   * @param {object} [params.metadata={}]
   * @returns {Promise<object>} Metadatos persistidos de la sesión
   */
  async registerSession({
    sessionId,
    ragId,
    userId = null,
    apiKeyId = null,
    transport = null,
    server = null,
    transportType = 'sse',
    metadata = {},
  }) {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const expiresAtIso = new Date(now + this.ttlMs).toISOString();

    const sessionMeta = {
      id: sessionId,
      rag_id: ragId || null,
      user_id: userId || null,
      api_key_id: apiKeyId || null,
      instance_id: this.instanceId,
      transport: transportType === 'streamable_http' ? 'streamable_http' : 'sse',
      status: 'active',
      metadata: metadata || {},
      last_heartbeat_at: nowIso,
      expires_at: expiresAtIso,
    };

    if (transport || server) {
      this._localTransports.set(sessionId, {
        transport,
        server,
        ragId,
        userId,
        apiKeyId,
        lastSeen: now,
        lastDbHeartbeat: now,
        lastRedisHeartbeat: now,
      });
    }

    // 1. Caché distribuida (RedisCache con TTL)
    try {
      await this.redisCache.setEx(this._cacheKey(sessionId), this.ttlSeconds, sessionMeta);
    } catch (err) {
      this.logger.warn({ err, sessionId }, '[mcpSessionContext] Error escribiendo sesión en RedisCache');
    }

    // 2. Persistencia durable en `mcp_sessions`
    try {
      const { error } = await this.supabase
        .from('mcp_sessions')
        .upsert(sessionMeta, { onConflict: 'id' });

      if (error) {
        this.logger.warn({ err: error, sessionId }, '[mcpSessionContext] Error persistiendo en mcp_sessions');
      }
    } catch (err) {
      this.logger.warn({ err, sessionId }, '[mcpSessionContext] Excepción persistiendo en mcp_sessions');
    }

    return sessionMeta;
  }

  /**
   * Obtiene el transport SSE local activo para el sessionId (si reside en esta instancia).
   * @param {string} sessionId
   * @returns {object|null}
   */
  getLocalTransport(sessionId) {
    return this._localTransports.get(sessionId) || null;
  }

  /**
   * Obtiene los metadatos distribuidos de la sesión (RedisCache → fallback `mcp_sessions`).
   * @param {string} sessionId
   * @returns {Promise<object|null>}
   */
  async getSessionMetadata(sessionId) {
    if (!sessionId) return null;

    try {
      const cached = await this.redisCache.get(this._cacheKey(sessionId));
      if (cached) return cached;
    } catch (err) {
      this.logger.warn({ err, sessionId }, '[mcpSessionContext] Error leyendo sesión de RedisCache');
    }

    try {
      const { data, error } = await this.supabase
        .from('mcp_sessions')
        .select('id, rag_id, user_id, api_key_id, instance_id, transport, status, metadata, last_heartbeat_at, expires_at')
        .eq('id', sessionId)
        .maybeSingle();

      if (error) {
        this.logger.warn({ err: error, sessionId }, '[mcpSessionContext] Error leyendo mcp_sessions');
        return null;
      }

      if (!data) return null;

      // Si está cerrada o expirada, no la devolvemos como activa
      if (data.status !== 'active') return null;
      if (data.expires_at && Date.parse(data.expires_at) <= Date.now()) {
        return null;
      }

      // Re-hidratar RedisCache
      try {
        await this.redisCache.setEx(this._cacheKey(sessionId), this.ttlSeconds, data);
      } catch (_) { /* best-effort */ }

      return data;
    } catch (err) {
      this.logger.warn({ err, sessionId }, '[mcpSessionContext] Excepción leyendo mcp_sessions');
      return null;
    }
  }

  /**
   * Obtiene la sesión combinando el transport local (si existe) con metadatos distribuidos.
   * @param {string} sessionId
   * @returns {Promise<{ local: object|null, metadata: object|null }>}
   */
  async getSession(sessionId) {
    const local = this.getLocalTransport(sessionId);
    const metadata = await this.getSessionMetadata(sessionId);
    return { local, metadata };
  }

  /**
   * Renueva el TTL de la sesión en memoria local, (throttled) en RedisCache y (throttled) en `mcp_sessions`.
   * @param {string} sessionId
   * @param {object|null} [knownMetadata=null]
   * @returns {Promise<void>}
   */
  async touchSession(sessionId, knownMetadata = null) {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const expiresAtIso = new Date(now + this.ttlMs).toISOString();

    const effectiveThrottleMs = Math.min(
      HEARTBEAT_THROTTLE_MS,
      Math.max(1000, Math.floor(this.ttlMs / 3))
    );

    const local = this._localTransports.get(sessionId);
    let shouldUpdateDb = true;
    let shouldUpdateRedis = true;
    if (local) {
      local.lastSeen = now;
      shouldUpdateDb = (now - (local.lastDbHeartbeat || 0)) >= HEARTBEAT_THROTTLE_MS;
      if (shouldUpdateDb) local.lastDbHeartbeat = now;
      shouldUpdateRedis = (now - (local.lastRedisHeartbeat || 0)) >= effectiveThrottleMs;
    }

    if (shouldUpdateRedis) {
      try {
        const existing = knownMetadata || (await this.redisCache.get(this._cacheKey(sessionId)));
        if (existing) {
          await this.redisCache.setEx(this._cacheKey(sessionId), this.ttlSeconds, {
            ...existing,
            last_heartbeat_at: nowIso,
            expires_at: expiresAtIso,
          });
          if (local) local.lastRedisHeartbeat = now;
        }
      } catch (err) {
        this.logger.warn({ err, sessionId }, '[mcpSessionContext] Error renovando TTL en RedisCache');
      }
    }

    if (shouldUpdateDb) {
      try {
        const { error } = await this.supabase
          .from('mcp_sessions')
          .update({ last_heartbeat_at: nowIso, expires_at: expiresAtIso })
          .eq('id', sessionId);

        if (error) {
          this.logger.warn({ err: error, sessionId }, '[mcpSessionContext] Error actualizando heartbeat en mcp_sessions');
        }
      } catch (err) {
        this.logger.warn({ err, sessionId }, '[mcpSessionContext] Excepción actualizando heartbeat en mcp_sessions');
      }
    }
  }

  /**
   * Cierra una sesión local y marca `status = 'closed'` en `mcp_sessions` + elimina de `RedisCache`.
   * @param {string} sessionId
   * @param {'closed'|'expired'} [finalStatus='closed']
   * @returns {Promise<void>}
   */
  async closeSession(sessionId, finalStatus = 'closed') {
    if (!sessionId) return;

    const local = this._localTransports.get(sessionId);
    if (local) {
      try {
        if (local.transport && typeof local.transport.close === 'function') {
          local.transport.close();
        }
      } catch (_) { /* ignore */ }
      this._localTransports.delete(sessionId);
    }

    try {
      await this.redisCache.del(this._cacheKey(sessionId));
    } catch (err) {
      this.logger.warn({ err, sessionId }, '[mcpSessionContext] Error eliminando sesión de RedisCache');
    }

    try {
      const { error } = await this.supabase
        .from('mcp_sessions')
        .update({ status: finalStatus, last_heartbeat_at: new Date().toISOString() })
        .eq('id', sessionId);

      if (error) {
        this.logger.warn({ err: error, sessionId }, '[mcpSessionContext] Error cerrando sesión en mcp_sessions');
      }
    } catch (err) {
      this.logger.warn({ err, sessionId }, '[mcpSessionContext] Excepción cerrando sesión en mcp_sessions');
    }
  }

  /**
   * Cierra ordenadamente todas las sesiones SSE/MCP locales activas en este proceso
   * sin lanzar excepciones no capturadas y limpia el registro local.
   * @returns {Promise<{ closed: number, errors: number }>}
   */
  async closeAllLocalSessions() {
    const entries = Array.from(this._localTransports.entries());
    this._localTransports.clear();

    let closed = 0;
    let errors = 0;

    for (const [sessionId, local] of entries) {
      try {
        if (local?.transport && typeof local.transport.close === 'function') {
          await Promise.resolve(local.transport.close());
        }
        if (local?.server && typeof local.server.close === 'function') {
          await Promise.resolve(local.server.close());
        }
        closed += 1;
      } catch (err) {
        errors += 1;
        this.logger.warn({ err, sessionId }, '[mcpSessionContext] Error cerrando sesión SSE/MCP local durante shutdown');
      }
    }

    return { closed, errors };
  }

  /**
   * Barrido de transports SSE locales inactivos.
   */
  async sweepExpiredSessions() {
    const now = Date.now();
    for (const [sessionId, sess] of this._localTransports.entries()) {
      if (now - sess.lastSeen > this.ttlMs) {
        this.logger.info({ sessionId, ragId: sess.ragId }, '[mcpSessionContext] Sweeping expired SSE session');
        await this.closeSession(sessionId, 'expired');
      }
    }
  }
}

const mcpSessionContext = new McpSessionStore();

// Sweeper periódico solo fuera de tests para evitar open handles en Jest
if (process.env.NODE_ENV !== 'test') {
  setInterval(() => {
    mcpSessionContext.sweepExpiredSessions().catch(() => {});
  }, 60000).unref();
}

mcpSessionContext.McpSessionStore = McpSessionStore;
mcpSessionContext.SESSION_TTL_SECONDS = SESSION_TTL_SECONDS;
mcpSessionContext.SESSION_TTL_MS = SESSION_TTL_MS;

module.exports = mcpSessionContext;
