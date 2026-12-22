/**
 * @file GraphPruningService.js
 * @description Servicio de poda polimórfica del grafo (Neo4j & Pinecone).
 *
 * NO DESTRUCTIVO POR DEFECTO: identifica nodos :Dato con hit rate = 0
 * y guarda las sugerencias en `graph_pruning_commands` (única fuente de verdad)
 * en lugar de eliminarlos directamente. El usuario debe aprobar la poda vía
 * POST /api/rags/:id/prune/apply.
 *
 * Referencia: docs/REPORT-Ideal-Flows.md §3 (Flujo Ideal 3: Checkpoints y Dry-Run)
 */

'use strict';

const PineconeHelper = require('./vector-stores/PineconeHelper');
const Neo4jHelper = require('./Neo4jHelper');
const { RagExecutionContext } = require('./rag/RagExecutionContext');
const GraphPruningRepository = require('../repositories/GraphPruningRepository');
const { LowUtilityPruningStrategy } = require('./ragas/PruningStrategies');
const { PruneGraphCommand } = require('./ragas/PruneGraphCommand');

class GraphPruningService {
    static _pruningStrategy = new LowUtilityPruningStrategy(0);

    /**
     * Inyecta una estrategia `IPruningStrategy` para identificar candidatos a poda.
     * @param {{ name: string, identifyCandidates: Function }} strategy
     */
    static setPruningStrategy(strategy) {
        if (!strategy || typeof strategy.identifyCandidates !== 'function') {
            throw new Error('Estrategia de poda inválida: debe implementar identifyCandidates().');
        }
        this._pruningStrategy = strategy;
    }

    /**
     * Crea una instancia de `PruneGraphCommand` encapsulando ragId y candidatos.
     */
    static createPruneCommand(ragId, candidateIds = [], opts = {}) {
        return new PruneGraphCommand({
            ragId,
            candidateIds,
            commandId: opts.commandId || null,
            strategyName: opts.strategyName || this._pruningStrategy.name,
            deps: opts.deps || {},
        });
    }

    /**
     * Analiza el grafo en modo dry-run usando la `IPruningStrategy` activa y
     * persiste la sugerencia en `graph_pruning_commands` (CU05).
     */
    static async analyzeAndSuggestPruning(ragId, usageTracker, opts = {}) {
        return this.pruneUnusedDataNodes(ragId, usageTracker, { ...opts, dryRun: true });
    }

    /**
     * Helper privado para cargar credenciales seguras sin serializarlas en la cola (F4/F5).
     */
    static async _resolveStoreCreds(ragId) {
        let ctx;
        try {
            ctx = await RagExecutionContext.load(ragId);
        } catch (err) {
            throw new Error(`Configuración no encontrada para ragId: ${ragId}. ${err.message}`);
        }
        if (!ctx) {
            throw new Error(`Configuración no encontrada para ragId: ${ragId}.`);
        }

        const { dbEngine, storeCredentials: creds } = ctx;
        return {
            dbEngine,
            neo4jConfig: dbEngine === 'Neo4j' ? creds : null,
            pineconeCreds: dbEngine === 'Pinecone' ? creds : null
        };
    }

    /**
     * Detección candidatos a poda.
     * Fix G1: Para Pinecone, invoca PineconeHelper.listVectorIds usando la API nativa de paginación SDK.
     *
     * @param {string} ragId
     * @param {object} usageTracker    { chunkId: hitCount }
     * @param {object} [opts]
     * @param {number} [opts.minHitRate=0]
     * @param {boolean} [opts.dryRun=true]  Por defecto true = no destructivo
     * @returns {Promise<object>} { deletedNodes, keptNodes, candidates, suggestions, dryRun }
     */
    static async pruneUnusedDataNodes(ragId, usageTracker, opts = {}) {
        const minHitRate = opts.minHitRate ?? 0;
        const dryRun = opts.dryRun !== false;

        const storeCreds = await this._resolveStoreCreds(ragId);
        const dbEngine = storeCreds.dbEngine;

        let allDatoChunkIds = [];

        if (dbEngine === 'Pinecone') {
            allDatoChunkIds = await PineconeHelper.listVectorIds(storeCreds.pineconeCreds, ragId);
        } else {
            try {
                const result = await Neo4jHelper.runQuery(storeCreds.neo4jConfig,
                    `MATCH (d:Dato {rag_id: $ragId})
                     WHERE d.is_sql IS NULL OR d.is_sql = false
                     RETURN d.chunk_id AS chunkId`,
                    { ragId }
                );
                allDatoChunkIds = result.records.map(r => r.get('chunkId')).filter(Boolean);
            } catch (err) {
                console.warn(`[Pruning] Error al listar nodos Dato en Neo4j: ${err.message}`);
                return { deletedNodes: 0, keptNodes: 0, error: err.message };
            }
        }

        const strategy = opts.strategy || this._pruningStrategy;
        const unusedChunkIds = strategy.identifyCandidates(allDatoChunkIds, usageTracker, {
            minHitRate,
            orphanChunkIds: opts.orphanChunkIds,
            redundantChunkIds: opts.redundantChunkIds,
        });

        if (unusedChunkIds.length === 0) {
            return { deletedNodes: 0, keptNodes: allDatoChunkIds.length, candidates: [] };
        }

        // Persistir sugerencia en tabla dedicada `graph_pruning_commands` (CU05)
        let persistedCommand = null;
        try {
            persistedCommand = await GraphPruningRepository.createSuggestion({
                ragId,
                evaluationResultId: opts.evaluationResultId || null,
                strategyName: strategy.name || 'ragas_low_utility_v1',
                targetNodes: unusedChunkIds,
                totalDatoNodes: allDatoChunkIds.length,
                idempotencyKey: opts.idempotencyKey || null,
            });
        } catch (cmdErr) {
            console.warn(`[Pruning] No se pudo persistir comando en graph_pruning_commands: ${cmdErr.message}`);
        }

        const suggestions = {
            commandId: persistedCommand?.id || null,
            strategyName: strategy.name || 'ragas_low_utility_v1',
            analyzedAt: new Date().toISOString(),
            totalNodes: allDatoChunkIds.length,
            candidates: unusedChunkIds.map(id => ({ chunkId: id })),
            minHitRate,
            applied: false
        };

        if (!dryRun && unusedChunkIds.length > 0) {
            const cmd = this.createPruneCommand(ragId, unusedChunkIds, {
                commandId: persistedCommand?.id || null,
                strategyName: strategy.name,
            });
            const execRes = await cmd.execute({
                actorUserId: opts.actorUserId || null,
                idempotencyKey: opts.idempotencyKey || null,
                evaluationResultId: opts.evaluationResultId || null,
            });

            return {
                commandId: execRes.commandId,
                deletedNodes: execRes.deletedNodes,
                keptNodes: allDatoChunkIds.length - execRes.deletedNodes,
                dryRun: false,
                candidates: unusedChunkIds.slice(0, 20)
            };
        }

        return {
            commandId: persistedCommand?.id || null,
            deletedNodes: 0,
            keptNodes: allDatoChunkIds.length,
            dryRun: true,
            candidates: unusedChunkIds.slice(0, 20),
            totalCandidates: unusedChunkIds.length,
            suggestions: suggestions
        };
    }

    /**
     * Aplicación de poda polimórfica vía `PruneGraphCommand.execute()` (CU05).
     * Lee exclusivamente de `graph_pruning_commands` (única fuente de verdad).
     *
     * @param {string} ragId
     * @param {object} [opts] - { actorUserId, idempotencyKey, expectedVersion, commandId }
     * @returns {Promise<object>} Resultado de la poda
     */
    static async applyPruningSuggestions(ragId, opts = {}) {
        let candidateIds = [];
        let commandId = opts.commandId || null;

        if (commandId) {
            const cmdRow = await GraphPruningRepository.findById(commandId);
            if (cmdRow && cmdRow.rag_id === ragId && Array.isArray(cmdRow.target_nodes)) {
                candidateIds = cmdRow.target_nodes.map(n => (typeof n === 'string' ? n : n.chunkId || n.chunk_id)).filter(Boolean);
            }
        }

        if (candidateIds.length === 0) {
            const latest = await GraphPruningRepository.findLatestByRag(ragId, 'suggested');
            if (latest && Array.isArray(latest.target_nodes) && latest.target_nodes.length > 0) {
                commandId = latest.id;
                candidateIds = latest.target_nodes.map(n => (typeof n === 'string' ? n : n.chunkId || n.chunk_id)).filter(Boolean);
            }
        }

        if (candidateIds.length === 0) {
            throw new Error('No hay sugerencias de poda para aplicar.');
        }

        const cmd = this.createPruneCommand(ragId, candidateIds, { commandId });
        return cmd.execute({
            actorUserId: opts.actorUserId || null,
            idempotencyKey: opts.idempotencyKey || null,
            expectedVersion: opts.expectedVersion ?? null,
        });
    }

    /**
     * Revierte un comando de poda ejecutado vía `PruneGraphCommand.undo()` (CU05).
     *
     * @param {string} ragId
     * @param {string} commandId
     * @param {object} [opts] - { actorUserId, reason, expectedVersion }
     * @returns {Promise<object>}
     */
    static async undoPruneCommand(ragId, commandId, opts = {}) {
        const cmd = this.createPruneCommand(ragId, [], { commandId });
        return cmd.undo({
            actorUserId: opts.actorUserId || null,
            reason: opts.reason || null,
            expectedVersion: opts.expectedVersion ?? null,
        });
    }

    /**
     * Purga nodos staging SQL rechazados (frequency_level = -1) de Neo4j.
     *
     * @param {object} neo4jConfig - { uri, user, password, database }
     * @param {string} ragId - ID del RAG
     * @returns {Promise<number>} Número de nodos purgados
     */
    static async purgeRejectedStagingNodes(neo4jConfig, ragId) {
        const countResult = await Neo4jHelper.runQuery(neo4jConfig,
            `MATCH (d:Dato {rag_id: $ragId, frequency_level: -1, is_sql: true}) RETURN count(d) AS count`,
            { ragId }
        );
        const totalRejected = countResult.records[0]?.get('count')?.toNumber() || 0;
        if (totalRejected === 0) return 0;

        const batchSize = 50;
        let purgedCount = 0;
        for (let i = 0; i < Math.ceil(totalRejected / batchSize); i++) {
            await Neo4jHelper.runQuery(neo4jConfig,
                `MATCH (d:Dato {rag_id: $ragId, frequency_level: -1, is_sql: true})
                 WITH d LIMIT $batchSize
                 DETACH DELETE d`,
                { ragId, batchSize }
            );
            purgedCount += Math.min(batchSize, totalRejected - purgedCount);
        }
        return purgedCount;
    }
}

module.exports = GraphPruningService;
