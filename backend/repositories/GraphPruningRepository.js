'use strict';

/**
 * @file GraphPruningRepository.js
 * @description Repositorio para la tabla `graph_pruning_commands` (CU05 — Command Pattern).
 *
 * Gestiona el ciclo de vida persistente de comandos de poda:
 *   suggested -> executing -> executed -> undone (o failed)
 * con soporte para optimistic locking (`state_version`), idempotencia (`idempotency_key`)
 * y snapshot de restauración (`backup_snapshot`).
 */

const BaseRepository = require('./BaseRepository');

const GRAPH_PRUNING_COMMAND_FIELDS = [
    'id',
    'rag_id',
    'evaluation_result_id',
    'strategy_name',
    'status',
    'outbox_status',
    'idempotency_key',
    'state_version',
    'target_nodes',
    'backup_snapshot',
    'executed_by',
    'executed_at',
    'undone_by',
    'undone_at',
    'undo_reason',
    'created_at',
    'updated_at',
].join(', ');

class GraphPruningRepository extends BaseRepository {
    constructor() {
        super('graph_pruning_commands', GRAPH_PRUNING_COMMAND_FIELDS);
    }

    /**
     * Crea un registro de sugerencia de poda (`status = 'suggested'`).
     * @param {object} params
     * @returns {Promise<object>}
     */
    async createSuggestion({
        ragId,
        evaluationResultId = null,
        strategyName = 'ragas_low_utility_v1',
        targetNodes = [],
        totalDatoNodes = null,
        idempotencyKey = null,
    }) {
        const now = new Date().toISOString();
        const hasTotalDatoNodes = totalDatoNodes !== null && totalDatoNodes !== undefined && Number.isFinite(Number(totalDatoNodes));
        const payload = {
            rag_id: ragId,
            evaluation_result_id: evaluationResultId,
            strategy_name: strategyName,
            status: 'suggested',
            outbox_status: 'pending',
            idempotency_key: idempotencyKey || null,
            state_version: 1,
            target_nodes: Array.isArray(targetNodes) ? targetNodes : [],
            backup_snapshot: hasTotalDatoNodes ? { total_dato_nodes: Number(totalDatoNodes) } : {},
            created_at: now,
            updated_at: now,
        };
        return this.create(payload, GRAPH_PRUNING_COMMAND_FIELDS);
    }

    /**
     * Busca un comando por su `idempotency_key`.
     * @param {string} idempotencyKey
     * @returns {Promise<object|null>}
     */
    async findByIdempotencyKey(idempotencyKey) {
        if (!idempotencyKey) return null;
        const { data, error } = await this.supabase
            .from(this.table)
            .select(GRAPH_PRUNING_COMMAND_FIELDS)
            .eq('idempotency_key', idempotencyKey)
            .maybeSingle();

        this._throwIfError(error, `findByIdempotencyKey(${idempotencyKey})`);
        return data || null;
    }

    /**
     * Obtiene el comando más reciente de un RAG (opcionalmente filtrado por status).
     * @param {string} ragId
     * @param {string|null} [status=null]
     * @returns {Promise<object|null>}
     */
    async findLatestByRag(ragId, status = null) {
        let query = this.supabase
            .from(this.table)
            .select(GRAPH_PRUNING_COMMAND_FIELDS)
            .eq('rag_id', ragId);

        if (status) {
            query = query.eq('status', status);
        }

        const { data, error } = await query
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        this._throwIfError(error, `findLatestByRag(${ragId})`);
        return data || null;
    }

    /**
     * Lista comandos de poda de un RAG (historial auditable).
     * @param {string} ragId
     * @param {object} [opts]
     * @returns {Promise<object[]>}
     */
    async listByRag(ragId, { status = null, limit = 50 } = {}) {
        let query = this.supabase
            .from(this.table)
            .select(GRAPH_PRUNING_COMMAND_FIELDS)
            .eq('rag_id', ragId);

        if (status) {
            query = query.eq('status', status);
        }

        const { data, error } = await query
            .order('created_at', { ascending: false })
            .limit(Math.min(Math.max(1, Number(limit) || 50), 200));

        this._throwIfError(error, `listByRag(${ragId})`);
        return data || [];
    }

    /**
     * Actualiza estado con optimistic locking sobre `state_version`.
     * Lanza 409 Conflict si la versión esperada no coincide.
     *
     * @param {string} commandId
     * @param {number|null} expectedVersion
     * @param {object} updates
     * @returns {Promise<object>}
     */
    async transitionWithVersion(commandId, expectedVersion, updates) {
        const current = await this.findById(commandId, GRAPH_PRUNING_COMMAND_FIELDS);
        if (expectedVersion !== null && expectedVersion !== undefined && current.state_version !== Number(expectedVersion)) {
            const err = new Error('Conflicto de versión en comando de poda.');
            err.statusCode = 409;
            err.code = 'VERSION_CONFLICT';
            err.currentVersion = current.state_version;
            throw err;
        }

        const nextVersion = (Number(current.state_version) || 1) + 1;
        const patch = {
            ...updates,
            state_version: nextVersion,
            updated_at: new Date().toISOString(),
        };

        let query = this.supabase
            .from(this.table)
            .update(patch)
            .eq('id', commandId)
            .eq('state_version', current.state_version)
            .select(GRAPH_PRUNING_COMMAND_FIELDS)
            .maybeSingle();

        const { data, error } = await query;
        this._throwIfError(error, `transitionWithVersion(${commandId})`);

        if (!data) {
            const err = new Error('Conflicto de concurrencia al actualizar el comando de poda.');
            err.statusCode = 409;
            err.code = 'VERSION_CONFLICT';
            throw err;
        }

        return data;
    }

    /**
     * Marca el comando como ejecutado y persiste el snapshot de restauración.
     * @param {string} commandId
     * @param {object} params
     * @returns {Promise<object>}
     */
    async markExecuted(commandId, {
        expectedVersion = null,
        executedBy = null,
        backupSnapshot = {},
        outboxStatus = 'synced',
        idempotencyKey = null,
    } = {}) {
        const updates = {
            status: 'executed',
            outbox_status: outboxStatus,
            backup_snapshot: backupSnapshot,
            executed_by: executedBy,
            executed_at: new Date().toISOString(),
        };
        if (idempotencyKey) {
            updates.idempotency_key = idempotencyKey;
        }
        return this.transitionWithVersion(commandId, expectedVersion, updates);
    }

    /**
     * Marca el comando como revertido (`undone`).
     * @param {string} commandId
     * @param {object} params
     * @returns {Promise<object>}
     */
    async markUndone(commandId, {
        expectedVersion = null,
        undoneBy = null,
        undoReason = null,
        outboxStatus = 'synced',
    } = {}) {
        return this.transitionWithVersion(commandId, expectedVersion, {
            status: 'undone',
            outbox_status: outboxStatus,
            undone_by: undoneBy,
            undone_at: new Date().toISOString(),
            undo_reason: undoReason,
        });
    }

    /**
     * Marca el comando como fallido.
     * @param {string} commandId
     * @param {number|null} expectedVersion
     * @returns {Promise<object>}
     */
    async markFailed(commandId, expectedVersion = null) {
        return this.transitionWithVersion(commandId, expectedVersion, {
            status: 'failed',
            outbox_status: 'failed',
        });
    }
}

module.exports = new GraphPruningRepository();
module.exports.GraphPruningRepository = GraphPruningRepository;
module.exports.GRAPH_PRUNING_COMMAND_FIELDS = GRAPH_PRUNING_COMMAND_FIELDS;
