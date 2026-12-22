'use strict';

/**
 * @file PendingItemRepository.js
 * @description Repositorio para la tabla `pending_knowledge_items`.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §8 / §17.
 */

const BaseRepository = require('./BaseRepository');

const FIELDS = 'id, rag_id, user_id, content, provenance, domain_score, dedup_hash, status, state_version, validated_by, validated_at, reward_paid_at, last_used_at, expires_at, created_at';

class PendingItemRepository extends BaseRepository {
    constructor() {
        super('pending_knowledge_items');
    }

    /**
     * @param {object} item - { rag_id, user_id, content, provenance, domain_score, dedup_hash, expires_at }
     * @returns {Promise<object>}
     */
    async create(item) {
        return super.create(item, FIELDS);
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
     * @param {string} id
     * @returns {Promise<object>}
     */
    async findById(id) {
        return super.findById(id, FIELDS);
    }

    /**
     * Fusiona claves en `provenance` (JSONB) sin pisar el resto (A4/F6).
     * @param {string} id
     * @param {object} updates
     * @returns {Promise<void>}
     */
    async mergeProvenance(id, updates) {
        const item = await this.findById(id);
        if (!item) return;
        const provenance = { ...(item.provenance || {}), ...updates };
        await this.updateBy('id', id, { provenance });
    }

    /**
     * Marca como `discarded` los pendientes caducados por inactividad en lotes acotados.
     * En PostgREST, `.update().limit()` no limita el UPDATE en PostgreSQL (solo el RETURNING),
     * por lo que primero selecciona un lote de IDs y luego actualiza con `.in('id', ids)`.
     *
     * @param {Date|string} cutoff
     * @param {number} [batchSize=500]
     * @param {string|null} [ragId=null]
     * @returns {Promise<{affected:number}>}
     */
    async expireBefore(cutoff, batchSize = 500, ragId = null) {
        const iso = cutoff instanceof Date ? cutoff.toISOString() : cutoff;
        let sel = this.supabase
            .from(this.table)
            .select('id')
            .lt('expires_at', iso)
            .eq('status', 'untested')
            .limit(batchSize);
        if (ragId) sel = sel.eq('rag_id', ragId);

        const { data: rows, error: selErr } = await sel;
        if (selErr) throw new Error(`[PendingItemRepository] Error al consultar pendientes expirados: ${selErr.message}`);

        const ids = (rows || []).map((r) => r.id).filter(Boolean);
        if (ids.length === 0) return { affected: 0 };

        const { error: updErr } = await this.supabase
            .from(this.table)
            .update({ status: 'discarded' })
            .in('id', ids);

        if (updErr) throw new Error(`[PendingItemRepository] Error al expirar pendientes: ${updErr.message}`);
        return { affected: ids.length };
    }

    /**
     * Desaloja los de menor prioridad y más antiguos para respetar el tope N
     * por nodo (A4). La prioridad vive en `provenance.priority`.
     * @param {string} ragId
     * @param {number} maxItems
     * @returns {Promise<number>} Cantidad desalojada
     */
    async evictOverLimit(ragId, maxItems) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, provenance, created_at')
            .eq('rag_id', ragId)
            .eq('status', 'untested');

        this._throwIfError(error, `evictOverLimit list(${ragId})`);

        const untested = data || [];
        const overflow = untested.length - maxItems;
        if (overflow <= 0) return 0;

        // Menor prioridad primero; empate → más antiguo primero.
        const sorted = [...untested].sort((a, b) => {
            const pa = Number(a.provenance?.priority) || 0;
            const pb = Number(b.provenance?.priority) || 0;
            if (pa !== pb) return pa - pb;
            return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        });

        const ids = sorted.slice(0, overflow).map((r) => r.id);
        if (ids.length === 0) return 0;

        const { error: updErr } = await this.supabase
            .from(this.table)
            .update({ status: 'discarded' })
            .in('id', ids);

        this._throwIfError(updErr, 'evictOverLimit update');
        return ids.length;
    }

    /**
     * Busca por hash de dedup (clave natural junto a rag_id).
     * @param {string} ragId
     * @param {string} dedupHash
     * @returns {Promise<object|null>}
     */
    async findByDedupHash(ragId, dedupHash) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('rag_id', ragId)
            .eq('dedup_hash', dedupHash)
            .maybeSingle();

        this._throwIfError(error, 'findByDedupHash');
        return data || null;
    }
}

module.exports = new PendingItemRepository();
