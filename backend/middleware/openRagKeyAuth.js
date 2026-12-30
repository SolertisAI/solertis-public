'use strict';

const ApiKeyRepository = require('../repositories/ApiKeyRepository');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const RagNodeRepository = require('../repositories/RagNodeRepository');
const { ragSlug } = require('../lib/queryHelpers');
const { extractApiKey } = require('../lib/authHelpers');
const { BoundedLruMap } = require('../lib/boundedLruMap');
const { getOrLoadInferenceContext } = require('../lib/inferenceContextCache');
const logger = require('../lib/logger');

const DEFAULT_RPM = 60;
const LAST_USED_THROTTLE_MS = 60 * 1000;
const FALLBACK_CACHE_MAX_SIZE = 1000;
const LAST_TOUCH_MAX_SIZE = 1000;

/**
 * Fallback en memoria cuando `../lib/redisCache` no está disponible
 * (sin timers/setInterval para evitar open handles en Jest).
 */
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
    // Fallback seguro si lib/redisCache aún no existe o está aislado en tests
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

const getEstimatedMaxCost = (pricePerCall) => Number(pricePerCall || 0).toFixed(4);

/**
 * Factory para el middleware de autenticación de API Keys en /v1 (CU11).
 * Permite DI de repositorios y RedisCache para tests unitarios aislados.
 *
 * @param {object} [deps={}]
 * @returns {import('express').RequestHandler}
 */
const createOpenRagKeyAuth = (deps = {}) => {
  const apiKeyRepo = deps.apiKeyRepository || ApiKeyRepository;
  const ragConfigRepo = deps.ragConfigRepository || RagConfigRepository;
  const ragNodeRepo = deps.ragNodeRepository || RagNodeRepository;
  const hasCustomRepos = Boolean(deps.ragConfigRepository || deps.ragNodeRepository);
  const requiredScopeDefault = deps.requiredScope !== undefined ? deps.requiredScope : 'openai';
  const lastUsedThrottleMs = deps.lastUsedThrottleMs ?? LAST_USED_THROTTLE_MS;
  const lastTouchMap = new BoundedLruMap({ maxSize: LAST_TOUCH_MAX_SIZE, ttlMs: lastUsedThrottleMs });

  const loadInferenceCtx = async (targetRagId) => {
    const loader = async () => {
      const [ragConfig, ragNode] = await Promise.all([
        typeof ragConfigRepo.findByRagId === 'function' ? ragConfigRepo.findByRagId(targetRagId) : null,
        typeof ragNodeRepo.findByIdForInference === 'function' ? ragNodeRepo.findByIdForInference(targetRagId) : null,
      ]);
      return { ragConfig: ragConfig || null, ragNode: ragNode || null };
    };
    return hasCustomRepos ? loader() : getOrLoadInferenceContext(targetRagId, loader);
  };

  return async (req, res, next) => {
    try {
      const rawApiKey = extractApiKey(req);

      if (!rawApiKey) {
        return res.status(401).json({
          error: { message: 'API Key no proporcionada (usar Authorization: Bearer o x-api-key).', type: 'invalid_request_error' }
        });
      }

      const keyRecord = await apiKeyRepo.findByApiKey(rawApiKey);
      if (!keyRecord) {
        return res.status(401).json({
          error: { message: 'API Key inválida o revocada.', type: 'authentication_error' }
        });
      }

      // 1. Validar status === 'active' (permitir null/undefined en filas legacy durante Expand)
      if (keyRecord.status !== undefined && keyRecord.status !== null && keyRecord.status !== 'active') {
        return res.status(401).json({
          error: { message: 'API Key inválida o revocada.', type: 'authentication_error' }
        });
      }

      // 2. Validar expiración (expires_at)
      if (keyRecord.expires_at) {
        const expMs = Date.parse(keyRecord.expires_at);
        if (Number.isFinite(expMs) && expMs <= Date.now()) {
          return res.status(401).json({
            error: { message: 'API Key expirada.', type: 'authentication_error' }
          });
        }
      }

      // 3. Validar scopes (si la key tiene scopes explícitos y la ruta requiere un scope)
      const requiredScope = req.requiredApiKeyScope !== undefined ? req.requiredApiKeyScope : requiredScopeDefault;
      if (requiredScope && Array.isArray(keyRecord.scopes)) {
        const hasScope = keyRecord.scopes.includes(requiredScope) || keyRecord.scopes.includes('*');
        if (!hasScope) {
          return res.status(403).json({
            error: { message: `API Key sin permisos para el scope requerido (${requiredScope}).`, type: 'permission_error' }
          });
        }
      }

      // 4. Rate limiting por API key (rate_limit_rpm) vía RedisCache
      const rpm = Number(keyRecord.rate_limit_rpm) > 0 ? Number(keyRecord.rate_limit_rpm) : DEFAULT_RPM;
      const cache = resolveRedisCache(deps.redisCache);
      const rlKey = `ratelimit:apikey:${keyRecord.id || keyRecord.api_key_prefix || 'anon'}:rpm`;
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
          return res.status(429).json({
            error: { message: `Rate limit excedido (${rpm} req/min para esta API Key).`, type: 'rate_limit_error' }
          });
        }
      } catch (rlErr) {
        logger.warn({ err: rlErr, apiKeyId: keyRecord.id }, '[solertisKeyAuth] Fallback abierto en error de Redis rate-limit');
      }

      // 5. Actualización asíncrona throttled de last_used_at (no bloquea el request)
      if (keyRecord.id && typeof apiKeyRepo.touchLastUsed === 'function') {
        const now = Date.now();
        const lastTouch = lastTouchMap.get(keyRecord.id) || 0;
        if (now - lastTouch >= lastUsedThrottleMs) {
          lastTouchMap.set(keyRecord.id, now);
          Promise.resolve(apiKeyRepo.touchLastUsed(keyRecord.id)).catch((touchErr) => {
            logger.warn({ err: touchErr, apiKeyId: keyRecord.id }, '[solertisKeyAuth] Error actualizando last_used_at');
          });
        }
      }

      req.apiKeyId = keyRecord.id;
      req.apiKeyRecord = keyRecord;
      req._gatewayRateLimitChecked = true;
      req.callerUserId = keyRecord.user_id;
      req.ragId = keyRecord.rag_id;
      req.providerCredentials = {
        providerName: keyRecord.provider_name || 'openai',
        apiKey: keyRecord.provider_api_key || '',
      };

      // 6. Adjuntar req.ragNode y req.ragConfig en paralelo (caché RAM local; elimina N+1 downstream)
      const targetRagId = keyRecord.rag_id || req.params?.ragId || null;
      if (targetRagId) {
        const ctx = await loadInferenceCtx(targetRagId);
        const ragConfig = ctx?.ragConfig || null;
        const ragNode = ctx?.ragNode || null;
        const advanced = ragConfig?.advanced || {};

        req.ragConfig = ragConfig;
        req.ragNode = ragNode;
        req.ragSlug = ragSlug(ragNode?.title);
        req.ragCreatorId = ragNode?.creator_id || null;

        req.ragPricingModel = advanced.pricingModel || 'free';
        req.pricePerCall = Number(advanced.pricePerCall) || 0.002;
        req.estimatedMaxCost = getEstimatedMaxCost(req.pricePerCall);
      } else {
        req.ragConfig = null;
        req.ragNode = null;
        req.ragPricingModel = 'free';
        req.pricePerCall = 0.002;
        req.estimatedMaxCost = 0.05;
      }

      next();
    } catch (err) {
      logger.error({ err }, '[solertisKeyAuth] Error de autenticación');
      return res.status(500).json({
        error: { message: 'Error interno de autenticación de gateway.', type: 'api_error' }
      });
    }
  };
};

const solertisKeyAuth = createOpenRagKeyAuth();

module.exports = {
  solertisKeyAuth,
  openRagKeyAuth: solertisKeyAuth,
  createOpenRagKeyAuth,
};
