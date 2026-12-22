'use strict';

/**
 * @file CatalogStrategies.js
 * @description Patrón Strategy (CU22 — Explorar Catálogo Global).
 *
 * Define la interfaz `ICatalogSearchStrategy` (alias `ICatalogQueryStrategy`) y las
 * estrategias concretas de consulta pública:
 *   - `RagCatalogStrategy`: consulta `rag_nodes` públicos con `.range(offset, offset + limit - 1)` + `{ count: 'exact' }`.
 *   - `McpCatalogStrategy`: consulta `mcp_nodes` públicos con `.range(offset, offset + limit - 1)` + `{ count: 'exact' }`.
 *   - `UnifiedDiscoverSqlStrategy`: consulta unificada sobre `rag_nodes` y `mcp_nodes` públicos
 *     con paginación SQL `.range(...)` y conteo exacto — SIN `factory_nodes`, SIN full-table fetch.
 */

const supabase = require('../../lib/supabase');
const logger = require('../../lib/logger');

const RAG_PUBLIC_SELECT = `
    id, title, short_description, category, status, visibility,
    tags, stars, forks, db_engine, dimensions, top_k,
    is_competition, competition_prize, created_at, updated_at,
    creator_id, parent_rag_id, accuracy, recall,
    creator:users!creator_id (id, username, avatar_style, avatar_seed, avatar_url)
`;

const MCP_PUBLIC_SELECT = `
    id, title, description, tool_name, tool_description,
    input_schema, output_schema, runtime,
    price_per_call_cents, creator_id, visibility, tags,
    total_calls, created_at, updated_at,
    creator:users!creator_id (id, username, avatar_style, avatar_seed, avatar_url)
`;

/**
 * Interfaz base para estrategias de búsqueda en el catálogo público.
 */
class ICatalogSearchStrategy {
    /**
     * Ejecuta la consulta paginada para una especificación `CatalogFilterSpec`.
     *
     * @param {object} _filterSpec
     * @returns {Promise<{ data: object[], count: number, totalCount: number, hasMore: boolean }>}
     */
    async executeQuery(_filterSpec) {
        throw new Error('ICatalogSearchStrategy.executeQuery() debe ser implementado por subclases.');
    }
}

/**
 * Estrategia de consulta para Nodos RAG públicos (`rag_nodes`).
 */
class RagCatalogStrategy extends ICatalogSearchStrategy {
    /**
     * @param {object} [deps]
     * @param {object} [deps.supabaseClient]
     */
    constructor(deps = {}) {
        super();
        this.supabase = deps.supabaseClient || supabase;
    }

    async executeQuery(filterSpec) {
        const { sanitizedQuery, tags = [], sort = 'created_at', sortOrder = 'desc', limit, offset } = filterSpec;
        const orderColumn = sort === 'stars' ? 'stars' : 'created_at';
        const ascending = sortOrder === 'asc';

        try {
            let query = this.supabase
                .from('rag_nodes')
                .select(RAG_PUBLIC_SELECT, { count: 'exact' })
                .eq('visibility', 'public')
                .order(orderColumn, { ascending });

            if (sanitizedQuery) {
                query = query.or(
                    `title.ilike.%${sanitizedQuery}%,short_description.ilike.%${sanitizedQuery}%`
                );
            }

            if (Array.isArray(tags) && tags.length > 0 && typeof query.overlaps === 'function') {
                query = query.overlaps('tags', tags);
            }

            query = query.range(offset, offset + limit - 1);

            const { data, count, error } = await query;
            if (error) {
                logger.warn({ err: error.message }, '[RagCatalogStrategy] rag_nodes query failed (degraded)');
                return { data: [], count: 0, totalCount: 0, hasMore: false };
            }

            const rows = (data || []).map((r) => ({
                ...r,
                type: 'rag',
                resource_id: r.id,
                resource_type: 'rag',
            }));

            const totalCount = typeof count === 'number' ? count : rows.length;
            const hasMore = offset + rows.length < totalCount;

            return { data: rows, count: totalCount, totalCount, hasMore };
        } catch (err) {
            logger.warn({ err: err.message }, '[RagCatalogStrategy] rag_nodes query threw (degraded)');
            return { data: [], count: 0, totalCount: 0, hasMore: false };
        }
    }
}

/**
 * Estrategia de consulta para Nodos MCP públicos (`mcp_nodes`).
 */
class McpCatalogStrategy extends ICatalogSearchStrategy {
    /**
     * @param {object} [deps]
     * @param {object} [deps.supabaseClient]
     */
    constructor(deps = {}) {
        super();
        this.supabase = deps.supabaseClient || supabase;
    }

    async executeQuery(filterSpec) {
        const { sanitizedQuery, tags = [], sort = 'created_at', sortOrder = 'desc', limit, offset } = filterSpec;
        const orderColumn = sort === 'total_calls' ? 'total_calls' : 'created_at';
        const ascending = sortOrder === 'asc';

        try {
            let query = this.supabase
                .from('mcp_nodes')
                .select(MCP_PUBLIC_SELECT, { count: 'exact' })
                .eq('visibility', 'public')
                .order(orderColumn, { ascending });

            if (sanitizedQuery) {
                query = query.or(
                    `title.ilike.%${sanitizedQuery}%,tool_name.ilike.%${sanitizedQuery}%`
                );
            }

            if (Array.isArray(tags) && tags.length > 0 && typeof query.overlaps === 'function') {
                query = query.overlaps('tags', tags);
            }

            query = query.range(offset, offset + limit - 1);

            const { data, count, error } = await query;
            if (error) {
                logger.warn({ err: error.message }, '[McpCatalogStrategy] mcp_nodes query failed (degraded)');
                return { data: [], count: 0, totalCount: 0, hasMore: false };
            }

            const rows = (data || []).map((m) => ({
                ...m,
                type: 'mcp',
                resource_id: m.id,
                resource_type: 'mcp',
            }));

            const totalCount = typeof count === 'number' ? count : rows.length;
            const hasMore = offset + rows.length < totalCount;

            return { data: rows, count: totalCount, totalCount, hasMore };
        } catch (err) {
            logger.warn({ err: err.message }, '[McpCatalogStrategy] mcp_nodes query threw (degraded)');
            return { data: [], count: 0, totalCount: 0, hasMore: false };
        }
    }
}

/**
 * Estrategia unificada para el catálogo público (`rag_nodes` + `mcp_nodes`).
 * Usa `.range(offset, offset + limit - 1)` + `{ count: 'exact' }` sobre ambas tablas
 * sin tocar jamás `factory_nodes` ni traer tablas completas a Node.js.
 */
class UnifiedDiscoverSqlStrategy extends ICatalogSearchStrategy {
    /**
     * @param {object} [deps]
     * @param {RagCatalogStrategy} [deps.ragStrategy]
     * @param {McpCatalogStrategy} [deps.mcpStrategy]
     * @param {object} [deps.supabaseClient]
     */
    constructor(deps = {}) {
        super();
        this.ragStrategy = deps.ragStrategy || new RagCatalogStrategy(deps);
        this.mcpStrategy = deps.mcpStrategy || new McpCatalogStrategy(deps);
    }

    async executeQuery(filterSpec) {
        const { limit, offset, sortOrder = 'desc' } = filterSpec;

        const [ragRes, mcpRes] = await Promise.all([
            this.ragStrategy.executeQuery(filterSpec),
            this.mcpStrategy.executeQuery(filterSpec),
        ]);

        const merged = [...ragRes.data, ...mcpRes.data];
        const dir = sortOrder === 'asc' ? 1 : -1;
        merged.sort((a, b) => {
            const ta = new Date(a.created_at || 0).getTime();
            const tb = new Date(b.created_at || 0).getTime();
            return (ta - tb) * dir;
        });

        const paged = merged.slice(0, limit);
        const totalCount = (ragRes.totalCount || 0) + (mcpRes.totalCount || 0);
        const hasMore = offset + paged.length < totalCount;

        return {
            data: paged,
            count: totalCount,
            totalCount,
            hasMore,
        };
    }
}

module.exports = {
    ICatalogSearchStrategy,
    ICatalogQueryStrategy: ICatalogSearchStrategy,
    RagCatalogStrategy,
    McpCatalogStrategy,
    UnifiedDiscoverSqlStrategy,
    RAG_PUBLIC_SELECT,
    MCP_PUBLIC_SELECT,
};
