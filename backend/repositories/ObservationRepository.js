'use strict';

/**
 * @file ObservationRepository.js
 * @description Repositorio para la tabla `observation_records`.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §3.
 */

const BaseRepository = require('./BaseRepository');
const { encrypt, decrypt } = require('../lib/crypto');

const FIELDS = 'id, session_id, rag_id, entry_point, user_id, status, payload, verdicts, created_at';

/**
 * Cifra un payload (objeto) a texto AES-256-GCM para almacenamiento en reposo.
 * @param {object} payload
 * @returns {string}
 */
function encryptPayload(payload) {
    return encrypt(JSON.stringify(payload));
}

/**
 * Descifra un payload persistido. Idempotente: un objeto (legacy/ya descifrado)
 * se devuelve tal cual; una cadena se descifra y parsea (best-effort).
 * @param {string|object|null} value
 * @returns {object|string|null}
 */
function decryptPayload(value) {
    if (value == null) return value;
    if (typeof value === 'object') return value;
    try { return JSON.parse(decrypt(value)); }
    catch (_) { return value; }
}

class ObservationRepository extends BaseRepository {
    constructor() {
        super('observation_records');
    }

    /** @param {object|null} row @returns {object|null} */
    _decryptRow(row) {
        if (!row || row.payload == null) return row;
        return { ...row, payload: decryptPayload(row.payload) };
    }

    /**
     * Crea un registro de observación (payload cifrado en reposo, P6.1).
     * @param {object} record - { session_id, rag_id, entry_point, user_id, payload?, verdicts? }
     * @returns {Promise<object>}
     */
    async create(record) {
        const encrypted = { ...record };
        if (encrypted.payload != null) {
            encrypted.payload = encryptPayload(encrypted.payload);
        }
        const created = await super.create(encrypted, FIELDS);
        return this._decryptRow(created);
    }

    /**
     * @param {string} id
     * @returns {Promise<object>}
     */
    async findById(id) {
        const row = await super.findById(id, FIELDS);
        return this._decryptRow(row);
    }

    /**
     * Marca una observación como procesada.
     * @param {string} id
     * @returns {Promise<void>}
     */
    async markProcessed(id) {
        await this.updateBy('id', id, { status: 'processed' });
    }

    /**
     * Observaciones elegibles para el juez muestreado.
     * @param {string} ragId
     * @param {object} opts - { samplingRate, since }
     * @returns {Promise<object[]>}
     */
    async listForJudge(ragId, opts = {}) {
        const { since } = opts;
        let query = this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('rag_id', ragId)
            .eq('status', 'pending');

        if (since) query = query.gte('created_at', new Date(since).toISOString());
        query = query.order('created_at', { ascending: false }).limit(100);

        const { data, error } = await query;
        this._throwIfError(error, `listForJudge(${ragId})`);
        return (data || []).map((r) => this._decryptRow(r));
    }

    /**
     * Observaciones elegibles para extracción de señales.
     * @param {string} ragId
     * @param {Date|string} [since]
     * @returns {Promise<object[]>}
     */
    async getEligibleForSignalExtraction(ragId, since) {
        let query = this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('rag_id', ragId)
            .eq('status', 'pending');

        if (since) query = query.gte('created_at', new Date(since).toISOString());
        query = query.order('created_at', { ascending: true }).limit(500);

        const { data, error } = await query;
        this._throwIfError(error, `getEligibleForSignalExtraction(${ragId})`);
        return (data || []).map((r) => this._decryptRow(r));
    }

    /**
     * Último mensaje del usuario para un RAG (para S6 — detección de repregunta).
     * @param {string} ragId
     * @param {string|null} [userId]
     * @returns {Promise<string|null>}
     */
    async getLastMessage(ragId, userId) {
        let query = this.supabase
            .from(this.table)
            .select('payload')
            .eq('rag_id', ragId)
            .order('created_at', { ascending: false })
            .limit(1);

        if (userId) query = query.eq('user_id', userId);

        const { data, error } = await query;
        this._throwIfError(error, `getLastMessage(${ragId})`);
        const payload = decryptPayload(data?.[0]?.payload);
        return payload?.message || null;
    }

    /**
     * Últimas observaciones de un RAG (para recuperar texto de contexto por item,
     * auto-validación E2 — P4.1).
     * @param {string} ragId
     * @param {number} [limit=200]
     * @returns {Promise<object[]>}
     */
    async listRecent(ragId, limit = 200) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('payload')
            .eq('rag_id', ragId)
            .order('created_at', { ascending: false })
            .limit(limit);

        this._throwIfError(error, `listRecent(${ragId})`);
        return (data || []).map((r) => ({ ...r, payload: decryptPayload(r.payload) }));
    }

    /**
     * Anonimiza payloads anteriores a la fecha dada (TTL ~7 días).
     * @param {Date|string} cutoff
     * @param {number} [batchSize=500]
     * @returns {Promise<{affected:number}>}
     */
    async truncatePayloadsBefore(cutoff, batchSize = 500) {
        const iso = cutoff instanceof Date ? cutoff.toISOString() : cutoff;
        const { data, error } = await this.supabase
            .from(this.table)
            .update({ payload: null })
            .lt('created_at', iso)
            .not('payload', 'is', null)
            .select('id')
            .limit(batchSize);

        if (error) throw new Error(`[ObservationRepository] Error al truncar payloads: ${error.message}`);
        return { affected: (data || []).length };
    }

    /**
     * Elimina filas anteriores a la fecha dada (purga física ~90 días).
     * @param {Date|string} cutoff
     * @param {number} [batchSize=500]
     * @returns {Promise<{affected:number}>}
     */
    async purgeBefore(cutoff, batchSize = 500) {
        const iso = cutoff instanceof Date ? cutoff.toISOString() : cutoff;
        const { data, error } = await this.supabase
            .from(this.table)
            .delete()
            .lt('created_at', iso)
            .select('id')
            .limit(batchSize);

        if (error) throw new Error(`[ObservationRepository] Error al purgar observaciones: ${error.message}`);
        return { affected: (data || []).length };
    }

    /**
     * Conteo de payloads truncables (para DRY_RUN).
     */
    async countTruncatablePayloads(cutoff) {
        const iso = cutoff instanceof Date ? cutoff.toISOString() : cutoff;
        const { count, error } = await this.supabase
            .from(this.table)
            .select('id', { count: 'exact', head: true })
            .lt('created_at', iso)
            .not('payload', 'is', null);

        if (error) return 0;
        return count || 0;
    }

    /**
     * Conteo de filas eliminables (para DRY_RUN).
     */
    async countPurgableRecords(cutoff) {
        const iso = cutoff instanceof Date ? cutoff.toISOString() : cutoff;
        const { count, error } = await this.supabase
            .from(this.table)
            .select('id', { count: 'exact', head: true })
            .lt('created_at', iso);

        if (error) return 0;
        return count || 0;
    }
}

module.exports = new ObservationRepository();
module.exports.encryptPayload = encryptPayload;
module.exports.decryptPayload = decryptPayload;
