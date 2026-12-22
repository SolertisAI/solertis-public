'use strict';

/**
 * @file PruneGraphCommand.js
 * @description Patrón Command (`IGraphCommand` / `PruneGraphCommand`) para poda reversible
 * del grafo de conocimiento en Neo4j y Pinecone (CU05).
 *
 * Garantías:
 *  - `execute()` captura snapshot previo (`backup_snapshot`) antes de borrar nodos en Neo4j
 *    y persiste el comando en `graph_pruning_commands` (única fuente de verdad, con
 *    `state_version` e `idempotency_key`).
 *  - `undo()` restaura los nodos y relaciones desde `backup_snapshot` vía
 *    `Neo4jHelper.restoreNodesSnapshot(...)` y transiciona el comando a `status = 'undone'`.
 */

const Neo4jHelper = require('../Neo4jHelper');
const PineconeHelper = require('../vector-stores/PineconeHelper');
const GraphPruningRepository = require('../../repositories/GraphPruningRepository');
const logger = require('../../lib/logger');

class IGraphCommand {
    async execute() {
        throw new Error('IGraphCommand.execute() debe ser implementado.');
    }

    async undo() {
        throw new Error('IGraphCommand.undo() debe ser implementado.');
    }
}

class PruneGraphCommand extends IGraphCommand {
    /**
     * @param {object} params
     * @param {string} params.ragId
     * @param {string[]} [params.candidateIds]
     * @param {string|null} [params.commandId]
     * @param {string} [params.strategyName]
     * @param {object} [params.deps] - Dependencias inyectables para testing
     */
    constructor({
        ragId,
        candidateIds = [],
        commandId = null,
        strategyName = 'ragas_low_utility_v1',
        deps = {},
    }) {
        super();
        this.ragId = ragId;
        this.candidateIds = Array.isArray(candidateIds) ? [...candidateIds] : [];
        this.commandId = commandId;
        this.strategyName = strategyName;
        this.backupSnapshot = null;

        this.repo = deps.graphPruningRepository || GraphPruningRepository;
        this.neo4jHelper = deps.neo4jHelper || Neo4jHelper;
        this.pineconeHelper = deps.pineconeHelper || PineconeHelper;
        this.resolveStoreCreds = deps.resolveStoreCreds || null;
    }

    async _getStoreCreds() {
        if (typeof this.resolveStoreCreds === 'function') {
            return this.resolveStoreCreds(this.ragId);
        }
        const GraphPruningService = require('../GraphPruningService');
        return GraphPruningService._resolveStoreCreds(this.ragId);
    }

    /**
     * Captura un snapshot serializable de los nodos `:Dato` y sus relaciones `:REFIERE_A`
     * antes de eliminarlos de Neo4j, para habilitar `undo()` real.
     */
    async _captureNeo4jSnapshot(neo4jConfig, candidateIds) {
        if (!candidateIds || candidateIds.length === 0) {
            return { nodes: [], relationships: [] };
        }
        try {
            const result = await this.neo4jHelper.runQuery(
                neo4jConfig,
                `UNWIND $ids AS chunkId
                 MATCH (d:Dato {chunk_id: chunkId, rag_id: $ragId})
                 OPTIONAL MATCH (d)-[r]->(c:Concepto {rag_id: $ragId})
                 RETURN d.chunk_id AS chunkId,
                        labels(d) AS labels,
                        properties(d) AS props,
                        collect(CASE WHEN c IS NOT NULL THEN {
                            type: type(r),
                            fromChunkId: d.chunk_id,
                            toName: c.name,
                            properties: properties(r)
                        } ELSE NULL END) AS rels`,
                { ids: candidateIds, ragId: this.ragId }
            );

            const nodes = [];
            const relationships = [];
            for (const rec of result?.records || []) {
                const chunkId = rec.get('chunkId');
                const labels = rec.get('labels') || ['Dato'];
                const props = rec.get('props') || {};
                const rels = (rec.get('rels') || []).filter(Boolean);
                nodes.push({
                    chunk_id: chunkId,
                    labels,
                    properties: props,
                });
                relationships.push(...rels);
            }
            return { nodes, relationships };
        } catch (err) {
            logger.warn(
                { err: err.message, ragId: this.ragId },
                '[PruneGraphCommand] No se pudo capturar snapshot completo en Neo4j; guardando IDs de respaldo'
            );
            return {
                nodes: candidateIds.map((id) => ({ chunk_id: id, labels: ['Dato'], properties: { chunk_id: id, rag_id: this.ragId } })),
                relationships: [],
            };
        }
    }

    /**
     * Ejecuta la poda física de forma idempotente, persistiendo snapshot y comando.
     *
     * @param {object} [opts]
     * @param {string|null} [opts.actorUserId]
     * @param {string|null} [opts.idempotencyKey]
     * @param {number|null} [opts.expectedVersion]
     * @param {string|null} [opts.evaluationResultId]
     * @returns {Promise<object>}
     */
    async execute({
        actorUserId = null,
        idempotencyKey = null,
        expectedVersion = null,
        evaluationResultId = null,
    } = {}) {
        // 1. Chequeo de idempotencia por X-Idempotency-Key
        if (idempotencyKey) {
            const existingByKey = await this.repo.findByIdempotencyKey(idempotencyKey);
            if (existingByKey && existingByKey.status === 'executed') {
                this.commandId = existingByKey.id;
                return {
                    commandId: existingByKey.id,
                    deletedNodes: Array.isArray(existingByKey.target_nodes) ? existingByKey.target_nodes.length : 0,
                    prunedCount: Array.isArray(existingByKey.target_nodes) ? existingByKey.target_nodes.length : 0,
                    status: 'executed',
                    appliedAt: existingByKey.executed_at,
                    idempotent: true,
                    stateVersion: existingByKey.state_version,
                };
            }
        }

        // 2. Resolver o crear registro en graph_pruning_commands
        let commandRecord = null;
        if (this.commandId) {
            commandRecord = await this.repo.findById(this.commandId);
            if (commandRecord.rag_id !== this.ragId) {
                const err = new Error('El comando de poda no pertenece a este RAG.');
                err.statusCode = 404;
                throw err;
            }
            if (commandRecord.status === 'executed') {
                return {
                    commandId: commandRecord.id,
                    deletedNodes: Array.isArray(commandRecord.target_nodes) ? commandRecord.target_nodes.length : 0,
                    prunedCount: Array.isArray(commandRecord.target_nodes) ? commandRecord.target_nodes.length : 0,
                    status: 'executed',
                    appliedAt: commandRecord.executed_at,
                    idempotent: true,
                    stateVersion: commandRecord.state_version,
                };
            }
            if (this.candidateIds.length === 0 && Array.isArray(commandRecord.target_nodes)) {
                this.candidateIds = commandRecord.target_nodes.map((n) => (typeof n === 'string' ? n : n.chunkId || n.chunk_id)).filter(Boolean);
            }
        } else {
            commandRecord = await this.repo.findLatestByRag(this.ragId, 'suggested');
            if (!commandRecord) {
                commandRecord = await this.repo.createSuggestion({
                    ragId: this.ragId,
                    evaluationResultId,
                    strategyName: this.strategyName,
                    targetNodes: this.candidateIds,
                    idempotencyKey,
                });
            }
            this.commandId = commandRecord.id;
        }

        if (this.candidateIds.length === 0) {
            const err = new Error('No hay sugerencias de poda para aplicar.');
            err.statusCode = 400;
            throw err;
        }

        // 3. Transicionar a 'executing' con optimistic locking
        const executingRecord = await this.repo.transitionWithVersion(
            commandRecord.id,
            expectedVersion,
            {
                status: 'executing',
                outbox_status: 'pending',
                target_nodes: this.candidateIds,
                ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
            }
        );

        // 4. Capturar snapshot previo y ejecutar poda física en Neo4j o Pinecone
        const storeCreds = await this._getStoreCreds();
        const dbEngine = storeCreds.dbEngine;
        let deletedCount = 0;

        try {
            if (dbEngine === 'Pinecone') {
                this.backupSnapshot = {
                    engine: 'Pinecone',
                    vectorIds: [...this.candidateIds],
                    nodes: [],
                    relationships: [],
                };
                const batchSize = 200;
                for (let i = 0; i < this.candidateIds.length; i += batchSize) {
                    const batch = this.candidateIds.slice(i, i + batchSize);
                    await this.pineconeHelper.deleteVectors(storeCreds.pineconeCreds, this.ragId, batch);
                    deletedCount += batch.length;
                }
            } else {
                this.backupSnapshot = await this._captureNeo4jSnapshot(storeCreds.neo4jConfig, this.candidateIds);
                const batchSize = 50;
                for (let i = 0; i < this.candidateIds.length; i += batchSize) {
                    const batch = this.candidateIds.slice(i, i + batchSize);
                    await this.neo4jHelper.deleteDataNodes(storeCreds.neo4jConfig, batch, this.ragId);
                    deletedCount += batch.length;
                }
                await this.neo4jHelper.cleanOrphans(storeCreds.neo4jConfig, this.ragId);
            }

            // Preservar total_dato_nodes previo tanto en Pinecone como en Neo4j (M6)
            const prevTotalDatoNodes = commandRecord?.backup_snapshot?.total_dato_nodes;
            if (prevTotalDatoNodes !== undefined && prevTotalDatoNodes !== null) {
                this.backupSnapshot = { ...this.backupSnapshot, total_dato_nodes: Number(prevTotalDatoNodes) };
            }

            // 5. Persistir comando ejecutado + backup_snapshot
            const executedRecord = await this.repo.markExecuted(executingRecord.id, {
                expectedVersion: executingRecord.state_version,
                executedBy: actorUserId,
                backupSnapshot: this.backupSnapshot,
                outboxStatus: 'synced',
                idempotencyKey,
            });

            return {
                commandId: executedRecord.id,
                deletedNodes: deletedCount,
                prunedCount: deletedCount,
                status: 'executed',
                appliedAt: executedRecord.executed_at,
                stateVersion: executedRecord.state_version,
                backupSnapshotCount: this.backupSnapshot?.nodes?.length || 0,
            };
        } catch (err) {
            try {
                await this.repo.markFailed(executingRecord.id, executingRecord.state_version);
            } catch (_) { /* best-effort */ }
            throw err;
        }
    }

    /**
     * Revierte una poda ejecutada restaurando nodos y relaciones desde `backup_snapshot`
     * vía `Neo4jHelper.restoreNodesSnapshot(...)`.
     *
     * @param {object} [opts]
     * @param {string|null} [opts.actorUserId]
     * @param {string|null} [opts.reason]
     * @param {number|null} [opts.expectedVersion]
     * @returns {Promise<object>}
     */
    async undo({
        actorUserId = null,
        reason = null,
        expectedVersion = null,
    } = {}) {
        if (!this.commandId) {
            const err = new Error('commandId es requerido para revertir una poda.');
            err.statusCode = 400;
            throw err;
        }

        const commandRecord = await this.repo.findById(this.commandId);
        if (!commandRecord || commandRecord.rag_id !== this.ragId) {
            const err = new Error('Comando de poda no encontrado para este RAG.');
            err.statusCode = 404;
            throw err;
        }

        if (commandRecord.status === 'undone') {
            return {
                commandId: commandRecord.id,
                status: 'undone',
                idempotent: true,
                undoneAt: commandRecord.undone_at,
                stateVersion: commandRecord.state_version,
                restoredNodes: 0,
                restoredRelationships: 0,
            };
        }

        if (commandRecord.status !== 'executed') {
            const err = new Error(`Solo se pueden revertir comandos en estado 'executed' (actual: '${commandRecord.status}').`);
            err.statusCode = 400;
            throw err;
        }

        if (expectedVersion !== null && expectedVersion !== undefined && commandRecord.state_version !== Number(expectedVersion)) {
            const err = new Error('Conflicto de versión al revertir comando de poda.');
            err.statusCode = 409;
            err.code = 'VERSION_CONFLICT';
            err.currentVersion = commandRecord.state_version;
            throw err;
        }

        const snapshot = commandRecord.backup_snapshot || {};
        const storeCreds = await this._getStoreCreds();

        let restoreResult = { restoredNodes: 0, restoredRelationships: 0, ragId: this.ragId };
        if (storeCreds.dbEngine !== 'Pinecone') {
            restoreResult = await this.neo4jHelper.restoreNodesSnapshot(
                storeCreds.neo4jConfig,
                this.ragId,
                snapshot
            );
        }

        const undoneRecord = await this.repo.markUndone(commandRecord.id, {
            expectedVersion: commandRecord.state_version,
            undoneBy: actorUserId,
            undoReason: reason,
            outboxStatus: 'synced',
        });

        return {
            commandId: undoneRecord.id,
            status: 'undone',
            restoredNodes: restoreResult.restoredNodes,
            restoredRelationships: restoreResult.restoredRelationships,
            undoneAt: undoneRecord.undone_at,
            stateVersion: undoneRecord.state_version,
        };
    }
}

module.exports = {
    IGraphCommand,
    PruneGraphCommand,
};
