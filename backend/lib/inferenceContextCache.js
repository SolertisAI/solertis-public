'use strict';

/**
 * @file inferenceContextCache.js
 * @description Caché LRU en RAM local de proceso para el contexto de inferencia
 * de RAGs (`ragConfig` + `ragNode`).
 *
 * Seguridad (Pilar #3):
 *   - Vive **100% en memoria local del proceso Node.js** vía `BoundedLruMap`.
 *   - **PROHIBIDO** serializar `RAG_CONFIG_CREDENTIALS` (`*_enc`) en Upstash Redis.
 *   - No cachea `null`/`undefined` ni pares donde tanto `ragConfig` como `ragNode` son null.
 */

const { BoundedLruMap } = require('./boundedLruMap');

const DEFAULT_MAX_SIZE = 200;
const DEFAULT_TTL_MS = 30 * 1000;

const cache = new BoundedLruMap({ maxSize: DEFAULT_MAX_SIZE, ttlMs: DEFAULT_TTL_MS });
let hits = 0;
let misses = 0;

/**
 * Obtiene el contexto de inferencia desde RAM local o lo carga usando `loaderFn`.
 * No almacena resultados nulos/vacíos para evitar negative-caching.
 *
 * @param {string} ragId
 * @param {() => Promise<{ ragConfig: object|null, ragNode: object|null }|null|undefined>} loaderFn
 * @returns {Promise<{ ragConfig: object|null, ragNode: object|null }|null|undefined>}
 */
async function getOrLoadInferenceContext(ragId, loaderFn) {
  if (!ragId || typeof loaderFn !== 'function') {
    return typeof loaderFn === 'function' ? loaderFn() : null;
  }

  const key = String(ragId);
  const cached = cache.get(key);
  if (cached !== undefined) {
    hits += 1;
    return cached;
  }

  misses += 1;
  const loaded = await loaderFn();
  if (
    loaded !== null &&
    loaded !== undefined &&
    !(loaded.ragConfig == null && loaded.ragNode == null)
  ) {
    cache.set(key, loaded, DEFAULT_TTL_MS);
  }
  return loaded;
}

/**
 * Invalida el contexto de inferencia para un `ragId` específico,
 * o limpia toda la caché si no se indica `ragId`.
 *
 * @param {string|null|undefined} [ragId]
 */
function invalidateInferenceContext(ragId) {
  if (!ragId) {
    cache.clear();
    return;
  }
  cache.delete(String(ragId));
}

/**
 * Limpia completamente la caché de contextos de inferencia y reinicia contadores.
 */
function clearInferenceContextCache() {
  cache.clear();
  hits = 0;
  misses = 0;
}

/**
 * Devuelve métricas ligeras de la caché local RAM.
 */
function getInferenceContextCacheStats() {
  return {
    size: cache.size,
    maxSize: cache.maxSize,
    ttlMs: DEFAULT_TTL_MS,
    hits,
    misses,
  };
}

module.exports = {
  getOrLoadInferenceContext,
  invalidateInferenceContext,
  clearInferenceContextCache,
  getInferenceContextCacheStats,
};
