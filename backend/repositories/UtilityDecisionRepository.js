'use strict';

/**
 * @file UtilityDecisionRepository.js
 * @description Repositorio para la tabla `utility_decisions`.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §6 / §17.
 */

const BaseRepository = require('./BaseRepository');

const FIELDS = 'id, rag_id, ledger_entry_id, item_id, item_type, action, status, state_version, idempotency_key, evidence, restore_payload, actor_user_id, created_at, executed_at, expires_at, undone_at, undone_by, undo_reason';

class UtilityDecisionRepository extends BaseRepository {
    constructor() {
        super('utility_decisions');
    }

    /**
     * @param {object} decision
     * @returns {Promise<object>}
     */
    async recordDecision(decision) {
        return super.create(decision, FIELDS);
    }

    /**
     * @param {string} ragId
     * @param {string} [status]
     * @returns {Promise<object[]>}
     */
    async listByRag(ragId, status) {
        let query = this.supabase.from(this.table).select(FIELDS).eq('rag_id', ragId);
        if (status) query = query.eq('status', status);
        query = query.order('created_at', { ascending: false });

        const { data, error } = await query;
        this._throwIfError(error, `listByRag(${ragId})`);
        return data || [];
    }

    /**
     * Audit trail de consolidaciones/podas/votos de un RAG.
     * @param {string} ragId
     * @returns {Promise<object[]>}
     */
    async listAudit(ragId) {
        return this.listByRag(ragId);
    }

    /**
     * @param {string} id
     * @returns {Promise<object>}
     */
    async findById(id) {
        return super.findById(id, FIELDS);
    }

    /**
     * @param {string} id
     * @param {object} updates
     * @returns {Promise<void>}
     */
    async update(id, updates) {
        await this.updateBy('id', id, updates);
    }
}

module.exports = new UtilityDecisionRepository();
