'use strict';

/**
 * @file ragTenantProtection.js
 * @description Protección en Redis para entornos Multi-Tenant (§4.3 del Plan):
 *   1. Rate Limiting granular combinado por `(rag_id, IP)` y ráfaga global por `rag_id`
 *      para consultas y endpoints de ingesta.
 *   2. Caché distribuida en Upstash Redis (`lib/redisCache.js`) para embeddings de consultas
 *      repetidas (`rag:qemb:<model>:<sha256>`, TTL 1h) y contextos recuperados de Neo4j
 *      (`rag:qctx:<ragId>:<topK>:<sha256>`, TTL 2 min), reduciendo drásticamente lecturas Bolt.
 */

const crypto = require('node:crypto');
const { redisCache: defaultRedis } = require('../lib/redisCache');

const EMBEDDING_CACHE_TTL_SEC = 3600; // 1 hora
const CONTEXT_CACHE_TTL_SEC = 120;    // 2 minutos

// Política dinámica ajustable en caliente por SystemHealthGovernor ($0)
let runtimeProtectionPolicy = {
  contextCacheTtlSec: CONTEXT_CACHE_TTL_SEC,
  maxPerIp: null,
  maxPerRag: null,
  anonMaxPerIp: null,
};

function setRuntimeProtectionPolicy(overrides = {}) {
  runtimeProtectionPolicy = {
    contextCacheTtlSec: Number.isFinite(Number(overrides.contextCacheTtlSec)) && Number(overrides.contextCacheTtlSec) > 0
      ? Number(overrides.contextCacheTtlSec)
      : CONTEXT_CACHE_TTL_SEC,
    maxPerIp: Number.isFinite(Number(overrides.maxPerIp)) && Number(overrides.maxPerIp) > 0
      ? Number(overrides.maxPerIp)
      : null,
    maxPerRag: Number.isFinite(Number(overrides.maxPerRag)) && Number(overrides.maxPerRag) > 0
      ? Number(overrides.maxPerRag)
      : null,
    anonMaxPerIp: Number.isFinite(Number(overrides.anonMaxPerIp)) && Number(overrides.anonMaxPerIp) > 0
      ? Number(overrides.anonMaxPerIp)
      : null,
  };
}

function getRuntimeProtectionPolicy() {
  return { ...runtimeProtectionPolicy };
}

function resetRuntimeProtectionPolicy() {
  runtimeProtectionPolicy = {
    contextCacheTtlSec: CONTEXT_CACHE_TTL_SEC,
    maxPerIp: null,
    maxPerRag: null,
    anonMaxPerIp: null,
  };
}

function sha256Short(input) {
  return crypto.createHash('sha256').update(String(input || ''), 'utf8').digest('hex').slice(0, 32);
}

/**
 * Middleware Express de Rate Limiting por `(rag_id, IP)` respaldado en Redis.
 *
 * @param {{ windowMs?: number, maxPerIp?: number, maxPerRag?: number, scope?: string }} [opts]
 */
function createRagScopedRateLimiter(opts = {}) {
  const windowMs = opts.windowMs || 60 * 1000; // 1 minuto
  const maxPerIp = opts.maxPerIp || 20;
  const maxPerRag = opts.maxPerRag || 120;
  const scope = opts.scope || 'query';
  const redis = opts.redisCache || defaultRedis;

  return async function ragScopedRateLimiter(req, res, next) {
    if (process.env.NODE_ENV === 'test' && !opts.enforceInTest) {
      return next();
    }

    const ragKey = String(req.params?.id || req.params?.slug || req.body?.rag_id || 'global')
      .trim()
      .toLowerCase()
      .slice(0, 80);
    // IP normalizada de forma consistente con rateLimiter.js (req.ip sin `::ffff:` tras trust proxy).
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown')
      .replace(/^::ffff:/, '')
      .split(',')[0]
      .trim();

    // `isAnonymous` se evalúa EXCLUSIVAMENTE sobre identidad ya verificada (`!req.user`).
    // No se confía en cabeceras ni cookies sin verificar para saltarse el clamp anónimo.
    const isAnonymous = !req.user;
    let effectiveMaxPerIp = maxPerIp;
    if (runtimeProtectionPolicy.maxPerIp !== null) {
      effectiveMaxPerIp = Math.min(effectiveMaxPerIp, runtimeProtectionPolicy.maxPerIp);
    }
    if (isAnonymous && runtimeProtectionPolicy.anonMaxPerIp !== null) {
      effectiveMaxPerIp = Math.min(effectiveMaxPerIp, runtimeProtectionPolicy.anonMaxPerIp);
    }
    const effectiveMaxPerRag = runtimeProtectionPolicy.maxPerRag !== null
      ? Math.min(maxPerRag, runtimeProtectionPolicy.maxPerRag)
      : maxPerRag;

    // `incrementWindow` espera SEGUNDOS, no milisegundos (bug TTL 16.6 h corregido).
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));

    try {
      const ipKey = `rag:rl:${scope}:ip:${ragKey}:${clientIp}`;
      const nodeKey = `rag:rl:${scope}:node:${ragKey}`;
      let ipCount;
      let nodeCount;

      if (typeof redis.incrementDualWindow === 'function') {
        ({ ipCount, nodeCount } = await redis.incrementDualWindow(
          ipKey,
          nodeKey,
          windowSeconds,
          effectiveMaxPerIp
        ));
      } else {
        ipCount = await redis.incrementWindow(ipKey, windowSeconds);
        nodeCount = ipCount > effectiveMaxPerIp
          ? -1
          : await redis.incrementWindow(nodeKey, windowSeconds);
      }

      if (ipCount > effectiveMaxPerIp) {
        return res.status(429).json({
          error: 'TooManyRequests',
          code: 'RAG_IP_RATE_LIMIT_EXCEEDED',
          message: 'Demasiadas solicitudes sobre este nodo RAG desde tu dirección IP. Intenta nuevamente en un minuto.',
        });
      }

      if (nodeCount > effectiveMaxPerRag) {
        return res.status(429).json({
          error: 'TooManyRequests',
          code: 'RAG_NODE_BURST_LIMIT_EXCEEDED',
          message: 'Este nodo RAG está recibiendo un alto volumen de tráfico. Reintenta en unos segundos.',
        });
      }
    } catch (_) {
      // Fail-open ante error transitorio de red con Redis
    }

    return next();
  };
}

/**
 * Caché en Redis para embeddings de consulta y resultados de recuperación vectorial.
 */
class RagQueryCacheService {
  constructor(deps = {}) {
    this.redis = deps.redisCache || defaultRedis;
  }

  async getOrComputeEmbedding(model, text, computeFn) {
    const cleanModel = String(model || 'default').toLowerCase();
    const key = `rag:qemb:${cleanModel}:${sha256Short(text)}`;
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        const parsed = typeof cached === 'string' ? JSON.parse(cached) : cached;
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (_) {
      // Continuar a cómputo real
    }

    const vec = await computeFn();
    if (Array.isArray(vec) && vec.length > 0) {
      try {
        await this.redis.setEx(key, EMBEDDING_CACHE_TTL_SEC, vec);
      } catch (_) {
        // Non-fatal
      }
    }
    return vec;
  }

  async getOrComputeContext(ragId, topK, queryText, computeFn) {
    const key = `rag:qctx:${ragId}:${topK}:${sha256Short(queryText)}`;
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        const parsed = typeof cached === 'string' ? JSON.parse(cached) : cached;
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {
      // Continuar a consulta Neo4j/Pinecone
    }

    const contexts = await computeFn();
    if (Array.isArray(contexts) && contexts.length > 0) {
      try {
        const dynamicTtl = runtimeProtectionPolicy.contextCacheTtlSec || CONTEXT_CACHE_TTL_SEC;
        await this.redis.setEx(key, dynamicTtl, contexts);
      } catch (_) {
        // Non-fatal
      }
    }
    return contexts;
  }
}

const ragQueryCacheService = new RagQueryCacheService();

module.exports = {
  createRagScopedRateLimiter,
  RagQueryCacheService,
  ragQueryCacheService,
  setRuntimeProtectionPolicy,
  getRuntimeProtectionPolicy,
  resetRuntimeProtectionPolicy,
  CONTEXT_CACHE_TTL_SEC,
};
