'use strict';

/**
 * @file UtilityLedgerRepository.js
 * @description Repositorio para la tabla `utility_ledger_entries`.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §6 / §17.
 */

const BaseRepository = require('./BaseRepository');

const FIELDS = 'id, rag_id, item_id, item_type, benchmark_state, ux_state, pos_weighted, neg_weighted, pos_users, neg_users, pos_effective, neg_effective, last_signal_at, confidence, created_at, updated_at';

class UtilityLedgerRepository extends BaseRepository {
    constructor() {
        super('utility_ledger_entries');
    }

    /**
     * Inserta/actualiza una entrada (upsert por clave natural rag_id+item_type+item_id).
     * @param {object} entry
     * @returns {Promise<object>}
     */
    async upsertEntry(entry) {
        const { data, error } = await this.supabase
            .from(this.table)
            .upsert(entry, { onConflict: 'rag_id,item_type,item_id' })
            .select(FIELDS)
            .single();

        this._throwIfError(error, 'upsertEntry');
        return data;
    }

    /**
     * @param {string} ragId
     * @returns {Promise<object[]>}
     */
    async listByRag(ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('rag_id', ragId)
            .order('updated_at', { ascending: false });

        this._throwIfError(error, `listByRag(${ragId})`);
        return data || [];
    }

    /**
     * Acumula evidencia de forma atómica vía la RPC `accumulate_ledger_evidence`.
     * Evita lost-update entre sesiones concurrentes (no-negociable wallet/atomía).
     * @param {object} evidence - { ragId, itemId, itemType, polarity, weight, userId }
     * @returns {Promise<void>}
     */
    async accumulateEvidence(evidence) {
        const { error } = await this.supabase.rpc('accumulate_ledger_evidence', {
            p_rag_id: evidence.ragId,
            p_item_id: evidence.itemId,
            p_item_type: evidence.itemType,
            p_polarity: evidence.polarity,
            p_weight: evidence.weight,
            p_user_id: evidence.userId || null,
        });

        if (error) {
            // La RPC podría no estar desplegada en entornos locales: no ocultar el error.
            this._throwIfError(error, 'accumulateEvidence');
        }
    }

    /**
     * Actualiza una entrada por id (usado por el lote nocturno para el recálculo
     * idempotente de usuarios distintos y confianza).
     * @param {string} id
     * @param {object} updates
     * @returns {Promise<void>}
     */
    async updateEntry(id, updates) {
        await this.updateBy('id', id, updates);
    }

    /**
     * Entradas del ledger por lista de item_id (para `retrieved_context` P4.1).
     * @param {string} ragId
     * @param {string[]} itemIds
     * @returns {Promise<object[]>}
     */
    async listByItems(ragId, itemIds) {
        if (!Array.isArray(itemIds) || itemIds.length === 0) return [];
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('rag_id', ragId)
            .in('item_id', itemIds);

        this._throwIfError(error, `listByItems(${ragId})`);
        return data || [];
    }

    /**
     * Entradas `untested` (sin estado de benchmark) para auto-validación E2 (P4.1).
     * @param {string} ragId
     * @param {number} [limit=20]
     * @returns {Promise<object[]>}
     */
    async listUntested(ragId, limit = 20) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('rag_id', ragId)
            .eq('ux_state', 'untested')
            .eq('benchmark_state', 'untested')
            .order('updated_at', { ascending: true })
            .limit(limit);

        this._throwIfError(error, `listUntested(${ragId})`);
        return data || [];
    }
}

module.exports = new UtilityLedgerRepository();
