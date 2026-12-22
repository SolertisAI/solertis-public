'use strict';

/**
 * @file McpVoteRepository.js
 * @description Repositorio para la tabla `mcp_votes` y agregaciones push-down SQL (CU15).
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: Refactor CU15.md §2, §4 y §6.
 *
 * Privacidad (T7): los agregados se obtienen SIEMPRE vía las RPCs
 * `get_mcp_vote_aggregates` / `get_mcp_vote_aggregates_batch` (sin user_id).
 * Performance: jamás descarga tablas completas a Node.js (evita truncamiento 1,000 filas PostgREST);
 * todas las escrituras de recálculo consolidan en `upsertVotesBatch` (0 N+1).
 */

const BaseRepository = require('./BaseRepository');

const FIELDS = 'id, user_id, mcp_node_id, verdict, confidence, windows, created_at, updated_at';

class McpVoteRepository extends BaseRepository {
    constructor() {
        super('mcp_votes');
    }

    /**
     * Upsert del voto único por (user_id, mcp_node_id).
     * @param {object} vote - { user_id, mcp_node_id, verdict, confidence, windows }
     * @returns {Promise<object>}
     */
    async upsertVote(vote) {
        const { data, error } = await this.supabase
            .from(this.table)
            .upsert(vote, { onConflict: 'user_id,mcp_node_id' })
            .select(FIELDS)
            .single();

        this._throwIfError(error, 'upsertVote');
        return data;
    }

    /**
     * Upsert en lote de múltiples votos en un único round-trip (elimina N+1).
     * @param {object[]} votes - Array de { user_id, mcp_node_id, verdict, confidence, windows, updated_at }
     * @returns {Promise<object[]>}
     */
    async upsertVotesBatch(votes) {
        if (!Array.isArray(votes) || votes.length === 0) return [];
        const { data, error } = await this.supabase
            .from(this.table)
            .upsert(votes, { onConflict: 'user_id,mcp_node_id' })
            .select(FIELDS);

        this._throwIfError(error, 'upsertVotesBatch');
        return data || [];
    }

    /**
     * @param {string} userId
     * @param {string} mcpNodeId
     * @returns {Promise<object|null>}
     */
    async getVote(userId, mcpNodeId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('user_id', userId)
            .eq('mcp_node_id', mcpNodeId)
            .maybeSingle();

        this._throwIfError(error, 'getVote');
        return data || null;
    }

    /**
     * Votos existentes de un MCP para un conjunto de usuarios (O1, evita N+1).
     * Ordenado descendentemente por `created_at` para determinismo.
     * @param {string} mcpNodeId
     * @param {string[]} userIds
     * @returns {Promise<object[]>}
     */
    async listByNodeAndUsers(mcpNodeId, userIds) {
        if (!Array.isArray(userIds) || userIds.length === 0) return [];
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('mcp_node_id', mcpNodeId)
            .in('user_id', userIds)
            .order('created_at', { ascending: false });

        this._throwIfError(error, 'listByNodeAndUsers');
        return data || [];
    }

    /**
     * Votos propios de un usuario (privacidad: solo el propio usuario).
     * Ordenado descendentemente por `created_at`.
     * @param {string} userId
     * @returns {Promise<object[]>}
     */
    async listByUser(userId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('user_id', userId)
            .order('created_at', { ascending: false });

        this._throwIfError(error, `listByUser(${userId})`);
        return data || [];
    }

    /**
     * Agregados de un MCP vía RPC SQL push-down (conteos, sin desglose por usuario).
     * @param {string} mcpNodeId
     * @returns {Promise<{mcp_node_id:string, likes:number, dislikes:number, total:number}|null>}
     */
    async aggregateByMcp(mcpNodeId) {
        const { data, error } = await this.supabase.rpc('get_mcp_vote_aggregates', {
            p_mcp_node_id: mcpNodeId,
        });

        if (error) this._throwIfError(error, `aggregateByMcp(${mcpNodeId})`);
        if (Array.isArray(data)) return data[0] || null;
        return data || null;
    }

    /**
     * Agregados para un conjunto de MCP vía RPC SQL push-down (marketplace, A8).
     * Maneja >1,000 votos con exactitud sin truncamiento de PostgREST.
     * @param {string[]} mcpNodeIds
     * @returns {Promise<Array<{mcp_node_id:string, likes:number, dislikes:number, total:number}>>}
     */
    async aggregateBatch(mcpNodeIds) {
        if (!Array.isArray(mcpNodeIds) || mcpNodeIds.length === 0) return [];
        const { data, error } = await this.supabase.rpc('get_mcp_vote_aggregates_batch', {
            p_mcp_node_ids: mcpNodeIds,
        });

        if (error) this._throwIfError(error, 'aggregateBatch');
        return Array.isArray(data) ? data : [];
    }

    /**
     * Estado de uso reciente de un MCP (acotado y ordenado, para calcular `non_operational`).
     * @param {string} mcpNodeId
     * @param {number} [limit=20]
     * @returns {Promise<Array<{status:string}>>}
     */
    async getRecentUsage(mcpNodeId, limit = 20) {
        const { data, error } = await this.supabase
            .from('mcp_usage_log')
            .select('status')
            .eq('mcp_node_id', mcpNodeId)
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error) {
            // mcp_usage_log puede no estar disponible en entornos parciales.
            return [];
        }
        return data || [];
    }

    /**
     * Invocaciones recientes de un MCP ordenadas descendentemente por `created_at`
     * para el cálculo determinístico de veredictos S9–S11.
     * @param {string} mcpNodeId
     * @param {number} [windowDays=30]
     * @param {number} [limit=500]
     * @returns {Promise<Array<{caller_user_id:string, status:string, output_json:any, created_at:string}>>}
     */
    async getUsageByUserWindow(mcpNodeId, windowDays = 30, limit = 500) {
        const since = new Date(Date.now() - windowDays * 86400000).toISOString();
        const { data, error } = await this.supabase
            .from('mcp_usage_log')
            .select('caller_user_id, status, output_json, created_at')
            .eq('mcp_node_id', mcpNodeId)
            .gte('created_at', since)
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error) this._throwIfError(error, `getUsageByUserWindow(${mcpNodeId})`);
        return data || [];
    }

    /**
     * Conteo exacto SQL (`head: true`) de invocaciones en `mcp_usage_log` para un nodo.
     * No descarga filas a Node.js (evita truncamiento de 1,000 filas).
     * @param {string} mcpNodeId
     * @returns {Promise<number>}
     */
    async getTotalCallsCount(mcpNodeId) {
        const { count, error } = await this.supabase
            .from('mcp_usage_log')
            .select('id', { count: 'exact', head: true })
            .eq('mcp_node_id', mcpNodeId);

        if (error) return 0;
        return Number(count) || 0;
    }

    /**
     * Conteo exacto SQL (`head: true`) de invocaciones para múltiples nodos MCP.
     * @param {string[]} mcpNodeIds
     * @returns {Promise<Map<string, number>>}
     */
    async getTotalCallsBatch(mcpNodeIds) {
        const counts = new Map();
        if (!Array.isArray(mcpNodeIds) || mcpNodeIds.length === 0) return counts;

        const results = await Promise.all(
            mcpNodeIds.map(async (id) => [id, await this.getTotalCallsCount(id)])
        );
        for (const [id, total] of results) {
            counts.set(id, total);
        }
        return counts;
    }

    /**
     * Tendencia de votos en los últimos 30 días usando conteos exactos SQL (`head: true`),
     * sin descargar filas crudas de `mcp_votes` a Node.js (inmune al límite de 1,000 filas).
     * @param {string} mcpNodeId
     * @returns {Promise<{likes:number, dislikes:number, total_votes:number}>}
     */
    async getTrend30d(mcpNodeId) {
        const since = new Date(Date.now() - 30 * 86400000).toISOString();

        const [likesRes, dislikesRes] = await Promise.all([
            this.supabase
                .from(this.table)
                .select('id', { count: 'exact', head: true })
                .eq('mcp_node_id', mcpNodeId)
                .eq('verdict', 'like')
                .gte('updated_at', since),
            this.supabase
                .from(this.table)
                .select('id', { count: 'exact', head: true })
                .eq('mcp_node_id', mcpNodeId)
                .eq('verdict', 'dislike')
                .gte('updated_at', since),
        ]);

        if (likesRes.error) this._throwIfError(likesRes.error, `getTrend30d:likes(${mcpNodeId})`);
        if (dislikesRes.error) this._throwIfError(dislikesRes.error, `getTrend30d:dislikes(${mcpNodeId})`);

        const likes = Number(likesRes.count) || 0;
        const dislikes = Number(dislikesRes.count) || 0;
        return { likes, dislikes, total_votes: likes + dislikes };
    }
}

module.exports = new McpVoteRepository();
module.exports.McpVoteRepository = McpVoteRepository;
