'use strict';

/**
 * @file CatalogReadCacheProxy.js
 * @description Patrón Caching Proxy (CU22 — Explorar Catálogo Global).
 *
 * Intercepta lecturas públicas de catálogo (`GET /api/discover`), rankings
 * (`top-competitions`, `top-trending`) y Model Registry (`GET /api/models/registry`)
 * sobre `lib/redisCache.js` con claves determinísticas y TTL corto (60s catálogo/rankings,
 * 300s Model Registry). Degrada de forma segura si Redis falla.
 */

const { redisCache } = require('../lib/redisCache');
const { hashSha256 } = require('../lib/crypto');
const { shouldBypassCache } = require('../lib/loadTestBypass');
const logger = require('../lib/logger');

const DEFAULT_CATALOG_TTL_SECONDS = 60;
const DEFAULT_RANKING_TTL_SECONDS = 60;
const DEFAULT_REGISTRY_TTL_SECONDS = 300;

class CatalogReadCacheProxy {
    /**
     * @param {object} [deps]
     * @param {import('../lib/redisCache').RedisCache} [deps.cache]
     * @param {number} [deps.catalogTtlSeconds=60]
     * @param {number} [deps.rankingTtlSeconds=60]
     * @param {number} [deps.registryTtlSeconds=300]
     */
    constructor(deps = {}) {
        this.cache = deps.cache || redisCache;
        this.catalogTtlSeconds = deps.catalogTtlSeconds || DEFAULT_CATALOG_TTL_SECONDS;
        this.rankingTtlSeconds = deps.rankingTtlSeconds || DEFAULT_RANKING_TTL_SECONDS;
        this.registryTtlSeconds = deps.registryTtlSeconds || DEFAULT_REGISTRY_TTL_SECONDS;
        this._inFlight = new Map();
        this._invalidationEpoch = 0;
    }

    /**
     * Clona de forma segura valores no nulos para impedir mutaciones por referencia
     * entre callers concurrentes (leader y followers de Singleflight) o HITs en memoria.
     * @private
     */
    _cloneSafe(val) {
        if (val === null || val === undefined) return val;
        return structuredClone(val);
    }

    /**
     * Resuelve una clave determinística a partir de un `CatalogFilterSpec`.
     * @param {object} filterSpec
     * @returns {string}
     */
    buildCatalogCacheKey(filterSpec) {
        if (filterSpec && typeof filterSpec.cacheKey === 'string' && filterSpec.cacheKey.length > 0) {
            return filterSpec.cacheKey;
        }
        return `catalog:discover:v1:${hashSha256(JSON.stringify(filterSpec || {})).slice(0, 24)}`;
    }

    /**
     * Consulta o pobla el caché para una búsqueda de catálogo público.
     *
     * @param {object} filterSpec
     * @param {{ executeQuery: (spec: object) => Promise<object> }} strategy
     * @returns {Promise<object>}
     */
    async getOrFetchCatalog(filterSpec, strategy) {
        const cacheKey = this.buildCatalogCacheKey(filterSpec);
        return this._getOrFetch(cacheKey, this.catalogTtlSeconds, () => strategy.executeQuery(filterSpec));
    }

    /**
     * Consulta o pobla el caché para `top-competitions`.
     *
     * @param {number} limit
     * @param {() => Promise<object[]>} fetcher
     * @returns {Promise<object[]>}
     */
    async getOrFetchTopCompetitions(limit, fetcher) {
        const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 4, 1), 50);
        const cacheKey = `catalog:top_competitions:${safeLimit}`;
        return this._getOrFetch(cacheKey, this.rankingTtlSeconds, fetcher);
    }

    /**
     * Consulta o pobla el caché para `top-trending`.
     *
     * @param {number} limit
     * @param {() => Promise<object[]>} fetcher
     * @returns {Promise<object[]>}
     */
    async getOrFetchTopTrending(limit, fetcher) {
        const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 4, 1), 50);
        const cacheKey = `catalog:top_trending:${safeLimit}`;
        return this._getOrFetch(cacheKey, this.rankingTtlSeconds, fetcher);
    }

    /**
     * Consulta o pobla el caché para el snapshot + ETag del Model Registry.
     *
     * @param {string|null|undefined} capability
     * @param {() => Promise<{ payload: object, etag: string }> | { payload: object, etag: string }} fetcher
     * @returns {Promise<{ payload: object, etag: string }>}
     */
    async getOrFetchModelRegistry(capability, fetcher) {
        const capKey = capability ? String(capability).trim().toLowerCase() : 'all';
        const cacheKey = `catalog:model_registry:${capKey}`;
        return this._getOrFetch(cacheKey, this.registryTtlSeconds, fetcher);
    }

    /**
     * Consulta o pobla el caché para el dashboard público de RAGs.
     * Solo debe usarse para invitados puros (`requestingUserId === null`), de modo que
     * jamás se sirva a un owner una respuesta cacheada de invitado ni viceversa.
     *
     * @param {() => Promise<object[]>} fetcher
     * @returns {Promise<object[]>}
     */
    async getOrFetchRagsDashboard(fetcher) {
        return this._getOrFetch('catalog:rags_dashboard:v1', this.catalogTtlSeconds, fetcher);
    }

    /**
     * Consulta o pobla el caché para el detalle público de un RAG (por id o slug).
     * Solo debe usarse para invitados puros (`requestingUserId === null`).
     *
     * @param {string} ragIdOrSlug
     * @param {() => Promise<object|null>} fetcher
     * @returns {Promise<object|null>}
     */
    async getOrFetchRagDetail(ragIdOrSlug, fetcher) {
        const key = typeof ragIdOrSlug === 'string' ? ragIdOrSlug : String(ragIdOrSlug || '');
        return this._getOrFetch(`catalog:rag_detail:v1:${key}`, this.catalogTtlSeconds, fetcher);
    }

    /**
     * Invalida todas las entradas de catálogo bajo el prefijo `catalog:`.
     * Incrementa `_invalidationEpoch` y limpia `_inFlight` para impedir que
     * un fetch en vuelo anterior a la mutación repoble el caché con datos viejos.
     * @returns {Promise<number>}
     */
    async invalidateCatalog() {
        this._invalidationEpoch += 1;
        this._inFlight.clear();
        try {
            return await this.cache.invalidatePrefix('catalog:');
        } catch (err) {
            logger.warn({ err: err.message }, '[CatalogReadCacheProxy] invalidateCatalog failed');
            return 0;
        }
    }

    /**
     * Helper interno read-through con Singleflight, epoch anti-stale y degradación segura.
     * Registra `fetchPromise` en `_inFlight` de forma síncrona **antes** de `await this.cache.get`
     * para evitar estampidas de `GET`s hacia Upstash Redis en caché fría.
     * @private
     */
    async _getOrFetch(cacheKey, ttlSeconds, fetcher) {
        if (shouldBypassCache()) {
            return fetcher();
        }

        const existingInFlight = this._inFlight.get(cacheKey);
        if (existingInFlight) {
            return this._cloneSafe(await existingInFlight);
        }

        const epochAtStart = this._invalidationEpoch;
        const fetchPromise = (async () => {
            try {
                const cached = await this.cache.get(cacheKey);
                if (cached !== null && cached !== undefined) {
                    return cached;
                }
            } catch (err) {
                logger.warn({ err: err.message, cacheKey }, '[CatalogReadCacheProxy] Cache read failed');
            }

            const fresh = await fetcher();
            if (fresh !== null && fresh !== undefined && this._invalidationEpoch === epochAtStart) {
                try {
                    await this.cache.setEx(cacheKey, ttlSeconds, fresh);
                } catch (err) {
                    logger.warn({ err: err.message, cacheKey }, '[CatalogReadCacheProxy] Cache write failed');
                }
            }
            return fresh;
        })();

        this._inFlight.set(cacheKey, fetchPromise);
        try {
            const result = await fetchPromise;
            return this._cloneSafe(result);
        } finally {
            if (this._inFlight.get(cacheKey) === fetchPromise) {
                this._inFlight.delete(cacheKey);
            }
        }
    }
}

const catalogReadCacheProxy = new CatalogReadCacheProxy();

module.exports = catalogReadCacheProxy;
module.exports.CatalogReadCacheProxy = CatalogReadCacheProxy;
module.exports.DEFAULT_CATALOG_TTL_SECONDS = DEFAULT_CATALOG_TTL_SECONDS;
module.exports.DEFAULT_RANKING_TTL_SECONDS = DEFAULT_RANKING_TTL_SECONDS;
module.exports.DEFAULT_REGISTRY_TTL_SECONDS = DEFAULT_REGISTRY_TTL_SECONDS;
