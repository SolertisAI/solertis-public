'use strict';

/**
 * @file control_ExplorarCatalogoGlobal.js
 * @description Controlador BCE de Fabricación Pura (CU22 — Explorar Catálogo Global)
 *   estructurado como Fachada (GoF Facade).
 *
 * Orquesta los 3 flujos públicos de CU22:
 *   1. `explorarCatalogoGlobal(...)`: `SafeSearchFilterBuilder` (Builder) →
 *      `ICatalogSearchStrategy` (Strategy: `RagCatalogStrategy`, `McpCatalogStrategy`,
 *      `UnifiedDiscoverSqlStrategy`) → `CatalogReadCacheProxy` (Caching Proxy, TTL 60s).
 *   2. `obtenerTopCompetitions(limit)` / `obtenerTopTrending(limit)`: rankings públicos
 *      cacheados vía `CatalogReadCacheProxy` (TTL 60s).
 *   3. `obtenerModelRegistry(capability, ifNoneMatchEtag)`: `ModelRegistryService` +
 *      `CatalogReadCacheProxy` (TTL 300s) con soporte `ETag` / `304 Not Modified`.
 */

const { SafeSearchFilterBuilder } = require('../services/discover/SafeSearchFilterBuilder');
const {
    RagCatalogStrategy,
    McpCatalogStrategy,
    UnifiedDiscoverSqlStrategy,
} = require('../services/discover/CatalogStrategies');
const catalogReadCacheProxy = require('../proxies/CatalogReadCacheProxy');
const modelRegistryService = require('../services/ModelRegistryService');

class ControlExplorarCatalogoGlobal {
    /**
     * @param {object} [deps] - Inyección de dependencias para testing
     */
    constructor(deps = {}) {
        this.filterBuilder = deps.filterBuilder || SafeSearchFilterBuilder;
        this.cacheProxy = deps.cacheProxy || catalogReadCacheProxy;
        this.modelRegistryService = deps.modelRegistryService || modelRegistryService;
        this._ragCrudService = deps.ragCrudService || null;

        const ragStrategy = deps.ragStrategy || new RagCatalogStrategy(deps);
        const mcpStrategy = deps.mcpStrategy || new McpCatalogStrategy(deps);
        const unifiedStrategy =
            deps.unifiedStrategy ||
            new UnifiedDiscoverSqlStrategy({ ...deps, ragStrategy, mcpStrategy });

        /** @type {Map<string, import('../services/discover/CatalogStrategies').ICatalogSearchStrategy>} */
        this.strategyRegistry = deps.strategyRegistry || new Map([
            ['rag', ragStrategy],
            ['mcp', mcpStrategy],
            ['unified', unifiedStrategy],
        ]);
    }

    /**
     * Lazy loader para RagCrudService evitando dependencias circulares.
     * @private
     */
    _getRagCrudService() {
        if (!this._ragCrudService) {
            this._ragCrudService = require('../services/RagCrudService');
        }
        return this._ragCrudService;
    }

    /**
     * Selecciona la estrategia concreta de consulta según `type` (`'rag'`, `'mcp'` o `null`).
     *
     * @param {string|null|undefined} type
     * @returns {import('../services/discover/CatalogStrategies').ICatalogSearchStrategy|null}
     */
    seleccionarEstrategia(type) {
        if (!type) {
            return this.strategyRegistry.get('unified') || null;
        }
        return this.strategyRegistry.get(type) || null;
    }

    /**
     * Flujo 1: Exploración global del catálogo público (`GET /api/discover`).
     *
     * Acepta un objeto de filtros `{ query, type, tags, sort, sortOrder, limit, offset }`
     * o argumentos posicionales `(rawQuery, type, tags, limit, offset)`.
     *
     * @param {object|string|null} [filtersOrQuery]
     * @param {string|null} [type]
     * @param {string[]|string|null} [tags]
     * @param {number|string} [limit]
     * @param {number|string} [offset]
     * @returns {Promise<{ data: object[], count: number, totalCount: number, hasMore: boolean }>}
     */
    async explorarCatalogoGlobal(filtersOrQuery = {}, type, tags, limit, offset) {
        const filterSpec = this.filterBuilder.buildSafeSpec(
            filtersOrQuery,
            type,
            tags,
            limit,
            offset
        );

        // Tipos no soportados o diferidos (p. ej. 'factory') retornan vacío sin tocar BD
        if (filterSpec.isUnsupportedType) {
            return { data: [], count: 0, totalCount: 0, hasMore: false };
        }

        const strategy = this.seleccionarEstrategia(filterSpec.type);
        if (!strategy) {
            return { data: [], count: 0, totalCount: 0, hasMore: false };
        }

        return this.cacheProxy.getOrFetchCatalog(filterSpec, strategy);
    }

    /**
     * Flujo 2a: Top competiciones públicas con caché distribuida (TTL 60s).
     *
     * @param {number} [limit=4]
     * @returns {Promise<object[]>}
     */
    async obtenerTopCompetitions(limit = 4) {
        const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 4, 1), 50);
        return this.cacheProxy.getOrFetchTopCompetitions(safeLimit, () =>
            this._getRagCrudService().getTopCompetitions(safeLimit)
        );
    }

    /**
     * Flujo 2b: Top RAGs trending públicos con caché distribuida (TTL 60s).
     *
     * @param {number} [limit=4]
     * @returns {Promise<object[]>}
     */
    async obtenerTopTrending(limit = 4) {
        const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 4, 1), 50);
        return this.cacheProxy.getOrFetchTopTrending(safeLimit, () =>
            this._getRagCrudService().getTopTrending(safeLimit)
        );
    }

    /**
     * Flujo 3: Model Registry con caché distribuida (TTL 300s) + ETag + 304 Not Modified.
     *
     * @param {string|null|undefined} capability
     * @param {string|null|undefined} ifNoneMatchEtag
     * @returns {Promise<{ notModified: boolean, etag: string, payload: object, cacheControl: string }>}
     */
    async obtenerModelRegistry(capability, ifNoneMatchEtag) {
        const validCap = this.modelRegistryService.validarCapability(capability);
        const snapshot = await this.cacheProxy.getOrFetchModelRegistry(validCap || null, () =>
            this.modelRegistryService.buildRegistrySnapshot(validCap)
        );

        const notModified = this.modelRegistryService.matchesEtag(ifNoneMatchEtag, snapshot.etag);

        return {
            notModified,
            etag: snapshot.etag,
            payload: snapshot.payload,
            cacheControl: 'public, max-age=300',
        };
    }
}

const controlExplorarCatalogoGlobal = new ControlExplorarCatalogoGlobal();

module.exports = controlExplorarCatalogoGlobal;
module.exports.ControlExplorarCatalogoGlobal = ControlExplorarCatalogoGlobal;
