'use strict';

/**
 * @file mcpRagAuth.js
 * @description Middleware multi-tenant estricto para el endpoint MCP /mcp/rags/:ragId.
 *
 * Autentica la API key del consumidor y verifica:
 * - status === 'active' (permitiendo null/undefined en filas legacy durante Expand)
 * - expires_at no expirada
 * - scopes incluye 'mcp' (o el scope configurado en la ruta)
 * - rate_limit_rpm vía RedisCache (429 al exceder)
 * - actualización throttled asíncrona de last_used_at
 * - permisos sobre el RAG:
 *   - Key específica (rag_id poblado): exige que keyRecord.rag_id === req.params.ragId
 *   - Key global (rag_id null): exige que el creador del RAG sea el dueño de la key
 * - adjunta req.ragNode y req.ragConfig para eliminar N+1 downstream.
 *
 * NO exige provider key del consumidor — el LLM externo aporta su propia inferencia.
 */

const ApiKeyRepository = require('../repositories/ApiKeyRepository');
const RagNodeRepository = require('../repositories/RagNodeRepository');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const { extractApiKey } = require('../lib/authHelpers');
const { BoundedLruMap } = require('../lib/boundedLruMap');
const { getOrLoadInferenceContext } = require('../lib/inferenceContextCache');
const logger = require('../lib/logger');

const DEFAULT_MCP_RPM = 120;
const LAST_USED_THROTTLE_MS = 60 * 1000;
const FALLBACK_CACHE_MAX_SIZE = 1000;
const LAST_TOUCH_MAX_SIZE = 1000;

const createInMemoryCacheFallback = () => {
  const store = new BoundedLruMap({ maxSize: FALLBACK_CACHE_MAX_SIZE });
  const windows = new BoundedLruMap({ maxSize: FALLBACK_CACHE_MAX_SIZE, ttlMs: 60 * 1000 });
  return {
    async get(key) {
      const value = store.get(key);
      return value === undefined ? null : value;
    },
    async setEx(key, ttlSeconds, value) {
      store.set(key, value, ttlSeconds * 1000);
    },
    async del(key) {
      store.delete(key);
      windows.delete(key);
    },
    async incrementWindow(key, windowSeconds = 60) {
      const now = Date.now();
      const windowMs = windowSeconds * 1000;
      const entry = windows.get(key);
      if (!entry || entry.resetAt <= now) {
        windows.set(key, { count: 1, resetAt: now + windowMs }, windowMs);
        return 1;
      }
      entry.count += 1;
      return entry.count;
    },
  };
};

const fallbackCache = createInMemoryCacheFallback();

const resolveRedisCache = (injectedCache) => {
  if (injectedCache) return injectedCache;
  try {
    const mod = require('../lib/redisCache');
    if (mod && mod.redisCache) return mod.redisCache;
  } catch (_) {
    // Fallback seguro si lib/redisCache no está disponible
  }
  return fallbackCache;
};

const incrementRateLimit = async (cache, key, windowSeconds = 60) => {
  if (typeof cache.incrementWindow === 'function') {
    const res = await cache.incrementWindow(key, windowSeconds);
    return typeof res === 'object' && res !== null ? Number(res.count ?? res.current ?? 1) : Number(res);
  }
  const current = Number(await cache.get(key)) || 0;
  const nextCount = current + 1;
  await cache.setEx(key, windowSeconds, nextCount);
  return nextCount;
};

const jsonRpcError = (res, status, code, message) => res.status(status).json({
  jsonrpc: '2.0',
  error: { code, message },
  id: null,
});

/**
 * Factory para el middleware MCP RAG Auth (CU12).
 * Permite DI de repositorios y RedisCache para tests unitarios aislados.
 *
 * @param {object} [deps={}]
 * @returns {import('express').RequestHandler}
 */
const createMcpRagAuth = (deps = {}) => {
  const apiKeyRepo = deps.apiKeyRepository || ApiKeyRepository;
  const ragNodeRepo = deps.ragNodeRepository || RagNodeRepository;
  const ragConfigRepo = deps.ragConfigRepository || RagConfigRepository;
  const hasCustomRepos = Boolean(deps.ragConfigRepository || deps.ragNodeRepository);
  const requiredScopeDefault = deps.requiredScope !== undefined ? deps.requiredScope : 'mcp';
  const lastUsedThrottleMs = deps.lastUsedThrottleMs ?? LAST_USED_THROTTLE_MS;
  const lastTouchMap = new BoundedLruMap({ maxSize: LAST_TOUCH_MAX_SIZE, ttlMs: lastUsedThrottleMs });

  const loadInferenceCtx = async (targetRagId) => {
    const loader = async () => {
      const [ragNode, ragConfig] = await Promise.all([
        typeof ragNodeRepo.findByIdForInference === 'function'
          ? ragNodeRepo.findByIdForInference(targetRagId)
          : null,
        typeof ragConfigRepo.findByRagId === 'function'
          ? ragConfigRepo.findByRagId(targetRagId)
          : null,
      ]);
      return { ragNode: ragNode || null, ragConfig: ragConfig || null };
    };
    return hasCustomRepos ? loader() : getOrLoadInferenceContext(targetRagId, loader);
  };

  return async (req, res, next) => {
    try {
      const rawApiKey = extractApiKey(req);
      if (!rawApiKey) {
        return jsonRpcError(res, 401, -32001, 'API Key no proporcionada (usar Authorization: Bearer o x-api-key).');
      }

      const keyRecord = await apiKeyRepo.findByApiKey(rawApiKey);
      if (!keyRecord) {
        return jsonRpcError(res, 401, -32001, 'API Key inválida o revocada.');
      }

      // 1. Validar status === 'active' (permitir null/undefined en filas legacy durante Expand)
      if (keyRecord.status !== undefined && keyRecord.status !== null && keyRecord.status !== 'active') {
        return jsonRpcError(res, 401, -32001, 'API Key inválida o revocada.');
      }

      // 2. Validar expiración (expires_at)
      if (keyRecord.expires_at) {
        const expMs = Date.parse(keyRecord.expires_at);
        if (Number.isFinite(expMs) && expMs <= Date.now()) {
          return jsonRpcError(res, 401, -32001, 'API Key expirada.');
        }
      }

      // 3. Validar scopes (por defecto 'mcp' si la key declara scopes explícitos)
      const requiredScope = req.requiredApiKeyScope !== undefined ? req.requiredApiKeyScope : requiredScopeDefault;
      if (requiredScope && Array.isArray(keyRecord.scopes)) {
        const hasScope = keyRecord.scopes.includes(requiredScope) || keyRecord.scopes.includes('*');
        if (!hasScope) {
          return jsonRpcError(res, 403, -32002, `API Key sin permisos para el scope requerido (${requiredScope}).`);
        }
      }

      // 4. Rate limiting por API key (rate_limit_rpm) vía RedisCache
      const rpm = Number(keyRecord.rate_limit_rpm) > 0 ? Number(keyRecord.rate_limit_rpm) : DEFAULT_MCP_RPM;
      const cache = resolveRedisCache(deps.redisCache);
      const rlKey = `ratelimit:apikey:${keyRecord.id || keyRecord.api_key_prefix || 'anon'}:mcp:rpm`;
      try {
        const currentCount = await incrementRateLimit(cache, rlKey, 60);
        if (typeof res.setHeader === 'function') {
          res.setHeader('X-RateLimit-Limit', String(rpm));
          res.setHeader('X-RateLimit-Remaining', String(Math.max(0, rpm - currentCount)));
        }
        if (currentCount > rpm) {
          if (typeof res.setHeader === 'function') {
            res.setHeader('Retry-After', '60');
          }
          return jsonRpcError(res, 429, -32003, `Rate limit excedido (${rpm} req/min para esta API Key).`);
        }
      } catch (rlErr) {
        logger.warn({ err: rlErr, apiKeyId: keyRecord.id }, '[mcpRagAuth] Fallback abierto en error de Redis rate-limit');
      }

      const ragId = req.params?.ragId;

      // 5. Key específica: debe matchear el ragId del endpoint
      if (keyRecord.rag_id) {
        if (keyRecord.rag_id !== ragId) {
          return jsonRpcError(res, 403, -32002, 'Esta API key no tiene acceso a este RAG.');
        }

        const ctx = await loadInferenceCtx(ragId);

        req.apiKeyId = keyRecord.id;
        req.apiKeyRecord = keyRecord;
        req.callerUserId = keyRecord.user_id;
        req.ragId = ragId;
        req.ragNode = ctx?.ragNode || null;
        req.ragConfig = ctx?.ragConfig || null;
      } else {
        // 6. Key global (sin rag_id): verificar que el creador del RAG sea el dueño de la key
        const ctx = await loadInferenceCtx(ragId);
        const ragNode = ctx?.ragNode || null;
        const ragConfig = ctx?.ragConfig || null;

        const ragCreatorId = ragNode?.creator_id
          || (typeof ragNodeRepo.getCreatorId === 'function' ? await ragNodeRepo.getCreatorId(ragId) : null);

        if (!ragCreatorId) {
          return jsonRpcError(res, 404, -32002, 'RAG no encontrado.');
        }

        if (keyRecord.user_id !== ragCreatorId) {
          return jsonRpcError(res, 403, -32002, 'Esta API key global no tiene acceso a este RAG (no eres el creador).');
        }

        req.apiKeyId = keyRecord.id;
        req.apiKeyRecord = keyRecord;
        req.callerUserId = keyRecord.user_id;
        req.ragId = ragId;
        req.ragNode = ragNode || { id: ragId, creator_id: ragCreatorId };
        req.ragConfig = ragConfig || null;
      }

      // 7. Actualización asíncrona throttled de last_used_at (no bloquea el request)
      if (keyRecord.id && typeof apiKeyRepo.touchLastUsed === 'function') {
        const now = Date.now();
        const lastTouch = lastTouchMap.get(keyRecord.id) || 0;
        if (now - lastTouch >= lastUsedThrottleMs) {
          lastTouchMap.set(keyRecord.id, now);
          Promise.resolve(apiKeyRepo.touchLastUsed(keyRecord.id)).catch((touchErr) => {
            logger.warn({ err: touchErr, apiKeyId: keyRecord.id }, '[mcpRagAuth] Error actualizando last_used_at');
          });
        }
      }

      return next();
    } catch (err) {
      logger.error({ err }, '[mcpRagAuth] Error de autenticación MCP');
      return jsonRpcError(res, 500, -32603, 'Error interno de autenticación MCP.');
    }
  };
};

const mcpRagAuth = createMcpRagAuth();
mcpRagAuth.createMcpRagAuth = createMcpRagAuth;

module.exports = mcpRagAuth;
