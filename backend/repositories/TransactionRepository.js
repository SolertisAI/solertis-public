'use strict';

/**
 * @file TransactionRepository.js
 * @description Repositorio para la tabla `transactions`.
 * Centraliza las queries del historial transaccional del usuario.
 */

const BaseRepository = require('./BaseRepository');
const { TRANSACTION_SUMMARY_FIELDS } = require('../lib/queryHelpers');

class TransactionRepository extends BaseRepository {
    constructor() {
        super('transactions', TRANSACTION_SUMMARY_FIELDS);
    }

    /**
     * Obtiene el historial de transacciones de un usuario, ordenado por fecha desc.
     * D2: select específico — excluye campos internos pesados o sensibles.
     * @param {string} userId
     * @returns {Promise<object[]>}
     */
    async findByUser(userId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, type, amount, description, created_at')
            .eq('user_id', userId)
            .order('created_at', { ascending: false });

        this._throwIfError(error, `findByUser(${userId})`);
        return data || [];
    }
}

module.exports = new TransactionRepository();
