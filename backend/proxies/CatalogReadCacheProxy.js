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
        if (shouldBypassCache()) {
            return strategy.executeQuery(filterSpec);
        }

        const cacheKey = this.buildCatalogCacheKey(filterSpec);

        try {
            const cached = await this.cache.get(cacheKey);
            if (cached !== null && cached !== undefined) {
                return cached;
            }
        } catch (err) {
            logger.warn({ err: err.message, cacheKey }, '[CatalogReadCacheProxy] Cache read failed; falling back to strategy');
        }

        const fresh = await strategy.executeQuery(filterSpec);

        try {
            await this.cache.setEx(cacheKey, this.catalogTtlSeconds, fresh);
        } catch (err) {
            logger.warn({ err: err.message, cacheKey }, '[CatalogReadCacheProxy] Cache write failed (ignored)');
        }

        return fresh;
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
     * @returns {Promise<number>}
     */
    async invalidateCatalog() {
        try {
            return await this.cache.invalidatePrefix('catalog:');
        } catch (err) {
            logger.warn({ err: err.message }, '[CatalogReadCacheProxy] invalidateCatalog failed');
            return 0;
        }
    }

    /**
     * Helper interno read-through con degradación segura.
     * @private
     */
    async _getOrFetch(cacheKey, ttlSeconds, fetcher) {
        if (shouldBypassCache()) {
            return fetcher();
        }

        try {
            const cached = await this.cache.get(cacheKey);
            if (cached !== null && cached !== undefined) {
                return cached;
            }
        } catch (err) {
            logger.warn({ err: err.message, cacheKey }, '[CatalogReadCacheProxy] Cache read failed');
        }

        const fresh = await fetcher();

        try {
            await this.cache.setEx(cacheKey, ttlSeconds, fresh);
        } catch (err) {
            logger.warn({ err: err.message, cacheKey }, '[CatalogReadCacheProxy] Cache write failed');
        }

        return fresh;
    }
}

const catalogReadCacheProxy = new CatalogReadCacheProxy();

module.exports = catalogReadCacheProxy;
module.exports.CatalogReadCacheProxy = CatalogReadCacheProxy;
module.exports.DEFAULT_CATALOG_TTL_SECONDS = DEFAULT_CATALOG_TTL_SECONDS;
module.exports.DEFAULT_RANKING_TTL_SECONDS = DEFAULT_RANKING_TTL_SECONDS;
module.exports.DEFAULT_REGISTRY_TTL_SECONDS = DEFAULT_REGISTRY_TTL_SECONDS;
