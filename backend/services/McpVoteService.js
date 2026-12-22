'use strict';

/**
 * @file McpVoteService.js
 * @description Votos MCP: agrega S9–S11 en like/dislike por (usuario, mcp_node),
 * con histéresis ≥2 ventanas, umbral neutral <3 usos. Jamás borra.
 *
 * Módulo de Adquisición de Aprendizaje Continuo — Refactorización CU15:
 * - Patrón Strategy (`ImplicitScoringStrategy` / `HybridScoringStrategy`).
 * - Push-down SQL en `McpVoteRepository` (sin descarga de tablas completas a Node.js).
 * - Upsert en lote (`upsertVotesBatch`) para erradicar N+1.
 *
 * El voto es un hecho del servidor (deriva de mcp_usage_log), no declarable por
 * el cliente (T8). Privacidad: agregados sin desglose por usuario (T7).
 */

const McpVoteRepository = require('../repositories/McpVoteRepository');
const McpToolRepository = require('../repositories/McpToolRepository');
const UtilityConfigService = require('./UtilityConfigService');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const { ImplicitScoringStrategy } = require('./mcp/McpScoringStrategies');
const { McpUsageLog, McpVote } = require('../domain/DomainEntities');

const defaultStrategy = new ImplicitScoringStrategy();

class McpVoteService {
    /**
     * Recalcula el voto de un MCP desde mcp_usage_log (idempotente, jamás borra).
     * Consolida todas las escrituras en un único `upsertVotesBatch` (0 N+1).
     *
     * @param {string} mcpNodeId
     * @param {object} [config]
     * @param {import('./mcp/McpScoringStrategies').IVoteScoringStrategy} [strategy]
     * @returns {Promise<{voted:number, skipped:number}>}
     */
    static async recalculateForNode(mcpNodeId, config, strategy = defaultStrategy) {
        const cfg = config || UtilityConfigService.mergeDefaults({});
        const activeStrategy = strategy || defaultStrategy;

        // Consulta ordenada por created_at DESC a través de la entidad McpUsageLog.
        const usage = await McpUsageLog.getUsageByUserWindow(mcpNodeId, 30, 500);

        const byUser = new Map();
        for (const u of usage || []) {
            if (!u.caller_user_id) continue;
            if (u.status === 'rejected') continue; // política de plataforma → no penaliza (O4)
            if (!byUser.has(u.caller_user_id)) {
                byUser.set(u.caller_user_id, { total: 0, success: 0, fail: 0, empty: 0 });
            }
            const agg = byUser.get(u.caller_user_id);
            agg.total++;
            if (u.status === 'success') {
                agg.success++;
                if (!u.output_json || (typeof u.output_json === 'object' && Object.keys(u.output_json).length === 0)) {
                    agg.empty++;
                }
            } else {
                agg.fail++; // error / timeout / refunded
            }
        }

        let skipped = 0;
        const windowKey = new Date().toISOString().slice(0, 10); // ventana diaria
        const nowIso = new Date().toISOString();

        // O1: resolver los votos existentes en un solo lote (evita N+1 getVote).
        const userIds = [...byUser.keys()];
        const existingVotes = await McpVoteRepository.listByNodeAndUsers(mcpNodeId, userIds);
        const votesByUser = new Map((existingVotes || []).map((v) => [v.user_id, v]));

        const votesToPersist = [];

        for (const [userId, uses] of byUser.entries()) {
            const current = activeStrategy.evaluateVerdict(uses, cfg);
            if (!current) {
                skipped++;
                continue;
            }

            const existing = votesByUser.get(userId) || null;
            const existingWindows = existing?.windows || {};

            // C2: la ventana actual se persiste SIEMPRE; el veredicto solo voltea
            // con ≥N ventanas consecutivas en sentido contrario (sin contar hoy dos veces).
            let finalVerdict = current;
            if (existing && !activeStrategy.shouldFlip(current, existing, windowKey, cfg.utilityVoteHysteresisWindows)) {
                finalVerdict = existing.verdict;
            }

            const windows = { ...existingWindows };
            windows[windowKey] = { verdict: current, uses: uses.total, success: uses.success, fail: uses.fail };

            votesToPersist.push(McpVote.new({
                user_id: userId,
                mcp_node_id: mcpNodeId,
                verdict: finalVerdict,
                confidence: 1.0,
                windows,
                updated_at: nowIso,
            }).toJSON());
        }

        if (votesToPersist.length > 0) {
            if (typeof McpVoteRepository.upsertVotesBatch === 'function') {
                await McpVoteRepository.upsertVotesBatch(votesToPersist);
            } else {
                // Fallback retrocompatible solo para mocks legacy que no definen upsertVotesBatch
                for (const vote of votesToPersist) {
                    await McpVoteRepository.upsertVote(vote);
                }
            }
        }

        return { voted: votesToPersist.length, skipped };
    }

    /**
     * Recalcula los votos de todos los MCP (lote nocturno), acotado por el RAG.
     * @param {string} [ragId]
     * @returns {Promise<{nodes:number, voted:number, skipped:number}>}
     */
    static async recalculate(ragId) {
        let nodes;
        if (ragId) {
            const ids = await McpToolRepository.findMcpNodeIdsByRagId(ragId);
            if (ids.length === 0) return { nodes: 0, voted: 0, skipped: 0 };
            nodes = ids.map((id) => ({ id }));
        } else {
            nodes = await McpToolRepository.findAllMcpNodes();
        }
        let voted = 0;
        let skipped = 0;
        for (const n of nodes || []) {
            const res = await this.recalculateForNode(n.id);
            voted += res.voted;
            skipped += res.skipped;
        }
        return { nodes: (nodes || []).length, voted, skipped };
    }

    /**
     * `non_operational`: true si 100% errores en la ventana reciente (dato, no castigo).
     * @param {string} mcpNodeId
     * @returns {Promise<boolean>}
     */
    static async isNonOperational(mcpNodeId) {
        const usage = await McpVoteRepository.getRecentUsage(mcpNodeId, 20);
        // O4/M3: `rejected` es decisión de política de plataforma, no un fallo de la herramienta.
        const executed = (usage || []).filter((u) => u.status !== 'rejected');
        if (executed.length === 0) return false;
        return executed.every((u) => u.status !== 'success');
    }

    /**
     * Resumen de votos de un MCP (agregado RPC + wilson_lower + non_operational).
     * @param {string} mcpNodeId
     * @param {import('./mcp/McpScoringStrategies').IVoteScoringStrategy} [strategy]
     * @returns {Promise<object>}
     */
    static async summaryFor(mcpNodeId, strategy = defaultStrategy) {
        const activeStrategy = strategy || defaultStrategy;
        const agg = await McpVoteRepository.aggregateByMcp(mcpNodeId);
        const likes = Number(agg?.likes) || 0;
        const dislikes = Number(agg?.dislikes) || 0;
        const [totalCalls, nonOperational] = await Promise.all([
            this._totalCalls(mcpNodeId),
            this.isNonOperational(mcpNodeId),
        ]);
        return {
            mcp_node_id: mcpNodeId,
            likes,
            dislikes,
            neutral: 0,
            total_uses: totalCalls, // M4: invocaciones reales, no votantes
            non_operational: nonOperational,
            wilson_lower: activeStrategy.computeWilsonLower(likes, dislikes),
        };
    }

    /**
     * `total_calls` de un MCP vía conteo exacto SQL (`head: true`).
     * @param {string} mcpNodeId
     * @returns {Promise<number>}
     */
    static async _totalCalls(mcpNodeId) {
        if (typeof McpVoteRepository.getTotalCallsCount === 'function') {
            return McpVoteRepository.getTotalCallsCount(mcpNodeId);
        }
        const supabase = require('../lib/supabase');
        const { count, error } = await supabase
            .from('mcp_usage_log')
            .select('id', { count: 'exact', head: true })
            .eq('mcp_node_id', mcpNodeId);
        if (error) return 0;
        return Number(count) || 0;
    }

    /**
     * Contrato armonizado CU15: agregados de varios MCP vía RPC SQL push-down
     * (`get_mcp_vote_aggregates_batch`) + conteos exactos `head: true` (sin truncamiento 1,000 filas).
     *
     * @param {string[]} mcpNodeIds
     * @param {import('./mcp/McpScoringStrategies').IVoteScoringStrategy} [strategy]
     * @returns {Promise<object[]>}
     */
    static async getAggregates(mcpNodeIds, strategy = defaultStrategy) {
        if (!Array.isArray(mcpNodeIds) || mcpNodeIds.length === 0) return [];
        const activeStrategy = strategy || defaultStrategy;

        const [aggs, totalCallsMap, nonOpEntries] = await Promise.all([
            McpVoteRepository.aggregateBatch(mcpNodeIds),
            typeof McpVoteRepository.getTotalCallsBatch === 'function'
                ? McpVoteRepository.getTotalCallsBatch(mcpNodeIds)
                : Promise.all(mcpNodeIds.map(async (id) => [id, await this._totalCalls(id)])).then((e) => new Map(e)),
            Promise.all(mcpNodeIds.map(async (id) => [id, await this.isNonOperational(id)])),
        ]);

        const byId = new Map((aggs || []).map((a) => [a.mcp_node_id, a]));
        const nonOpMap = new Map(nonOpEntries);

        return mcpNodeIds.map((id) => {
            const agg = byId.get(id);
            const likes = Number(agg?.likes) || 0;
            const dislikes = Number(agg?.dislikes) || 0;
            return {
                mcp_node_id: id,
                likes,
                dislikes,
                neutral: 0,
                total_uses: totalCallsMap.get(id) || 0,
                non_operational: Boolean(nonOpMap.get(id)),
                wilson_lower: activeStrategy.computeWilsonLower(likes, dislikes),
            };
        });
    }

    /**
     * Alias retrocompatible de `getAggregates`.
     * @param {string[]} mcpNodeIds
     * @returns {Promise<object[]>}
     */
    static async listAggregates(mcpNodeIds) {
        return this.getAggregates(mcpNodeIds);
    }

    /**
     * Contrato armonizado CU15: votos propios del usuario actual.
     * @param {string} userId
     * @returns {Promise<object[]>}
     */
    static async getMyVotes(userId) {
        return McpVoteRepository.listByUser(userId);
    }

    /**
     * Alias retrocompatible de `getMyVotes`.
     * @param {string} userId
     * @returns {Promise<object[]>}
     */
    static async myVotes(userId) {
        return this.getMyVotes(userId);
    }

    /**
     * Votos de los MCP adjuntos a un RAG (owner).
     * @param {string} ragId
     * @param {string} userId
     * @returns {Promise<Record<string, object>>}
     */
    static async ragVotes(ragId, userId) {
        await ragNodeRepository.verifyOwnership(ragId, userId);

        const ids = await McpToolRepository.findMcpNodeIdsByRagId(ragId);
        const aggs = await this.getAggregates(ids);
        return Object.fromEntries(aggs.map((a) => [a.mcp_node_id, a]));
    }

    /**
     * Contrato armonizado CU15: estadísticas del creador de un MCP (agregados + tendencia 30d).
     * @param {string} mcpNodeId
     * @param {string} userId
     * @returns {Promise<object>}
     */
    static async getCreatorStats(mcpNodeId, userId) {
        const node = await McpToolRepository.findNodeCreator(mcpNodeId);

        if (!node) {
            const err = new Error('MCP Node no encontrado.');
            err.statusCode = 404;
            throw err;
        }
        if (node.creator_id !== userId) {
            const err = new Error('No tienes permisos para ver estas estadísticas.');
            err.statusCode = 403;
            throw err;
        }

        const [summary, trend30d] = await Promise.all([
            this.summaryFor(mcpNodeId),
            this.trend30d(mcpNodeId),
        ]);
        return { ...summary, trend_30d: trend30d };
    }

    /**
     * Alias retrocompatible de `getCreatorStats`.
     * @param {string} mcpNodeId
     * @param {string} userId
     * @returns {Promise<object>}
     */
    static async creatorStats(mcpNodeId, userId) {
        return this.getCreatorStats(mcpNodeId, userId);
    }

    /**
     * Tendencia de votos en los últimos 30 días vía SQL push-down (`McpVoteRepository.getTrend30d`).
     * @param {string} mcpNodeId
     * @returns {Promise<{likes:number, dislikes:number, total_votes:number}>}
     */
    static async trend30d(mcpNodeId) {
        return McpVoteRepository.getTrend30d(mcpNodeId);
    }

    /**
     * Alias retrocompatible de `trend30d`.
     * @param {string} mcpNodeId
     */
    static async _trend30d(mcpNodeId) {
        return this.trend30d(mcpNodeId);
    }
}

module.exports = McpVoteService;
