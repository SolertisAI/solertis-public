'use strict';

/**
 * @file SignalRepository.js
 * @description Repositorio para la tabla `utility_signals`.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §4 / §17.
 */

const BaseRepository = require('./BaseRepository');

const FIELDS = 'id, observation_id, rag_id, user_id, item_id, item_type, signal_key, polarity, weight, source, created_at';

// §3.6#2 — reputación anti-troleo: proxy de confianza por usuario.
// Un usuario con más historial de señales (S1–S5) pesa más; sus negativos
// pierden poder si su confianza es baja. Placeholder del ΔQ RLHF (ampliable).
const RELIABILITY_FLOOR = 0.5;
const RELIABILITY_STEP = 0.1;
const RELIABILITY_FULL_SIGNALS = 5;

/**
 * Factor de confianza 0.5..1.0 según el número de señales aportadas por el usuario.
 * @param {number} signalCount
 * @returns {number}
 */
function userConfidenceFactor(signalCount) {
    const c = Number(signalCount) || 0;
    return Math.min(1.0, RELIABILITY_FLOOR + RELIABILITY_STEP * c);
}

class SignalRepository extends BaseRepository {
    constructor() {
        super('utility_signals');
    }

    /**
     * Inserta un lote de señales de forma idempotente (ON CONFLICT DO NOTHING)
     * para soportar el índice único parcial de Fase 7
     * `(observation_id, item_type, item_id, signal_key) WHERE observation_id IS NOT NULL`.
     * @param {object[]} signals
     * @returns {Promise<object[]>}
     */
    async createBatch(signals) {
        if (!Array.isArray(signals) || signals.length === 0) return [];

        // Vía rápida atómica en 1 RTT vía RPC PostgreSQL para lotes con observation_id
        // (soporta índice único parcial WHERE observation_id IS NOT NULL sin caer en 42P10).
        // Los lotes exclusivamente de feedback declarado por usuario (observation_id == null, CU16)
        // se insertan directamente para preservar la ruta de conflicto 23505 (409 Conflict).
        const hasObservationSignals = signals.some((s) => s && s.observation_id != null);
        if (hasObservationSignals && typeof this.supabase?.rpc === 'function') {
            const { data: rpcData, error: rpcErr } = await this.supabase.rpc(
                'atomic_upsert_utility_signals',
                { p_signals: signals }
            );
            if (!rpcErr) {
                return rpcData || [];
            }
            // Solo caer al fallback si la función aún no existe en BD (42883 / PGRST202).
            // Cualquier otro error (incluyendo 23505 de uq_utility_signals_user_feedback en CU16) se propaga.
            if (rpcErr.code !== '42883' && rpcErr.code !== 'PGRST202') {
                this._throwIfError(rpcErr, 'createBatch(rpc)');
            }
        }

        const { data, error } = await this.supabase
            .from(this.table)
            .upsert(signals, {
                onConflict: 'observation_id,item_type,item_id,signal_key',
                ignoreDuplicates: true,
            })
            .select(FIELDS);

        // PostgREST ON CONFLICT no puede emitir predicados WHERE para índices únicos parciales
        // (PostgreSQL 42P10). Fallback idempotente: insertar ignorando duplicados 23505 de observación,
        // pero propagando siempre 23505 de feedback declarado por usuario (CU16 → 409 Conflict).
        if (error && error.code === '42P10') {
            const inserted = [];
            for (const sig of signals) {
                const { data: row, error: insErr } = await this.supabase
                    .from(this.table)
                    .insert(sig)
                    .select(FIELDS)
                    .maybeSingle();
                if (insErr) {
                    const isUserFeedbackConflict =
                        String(insErr.message || '').includes('uq_utility_signals_user_feedback') ||
                        sig.observation_id == null ||
                        sig.source === 'user_declared';
                    if (insErr.code === '23505' && !isUserFeedbackConflict) {
                        continue; // duplicado idempotente de observación
                    }
                    this._throwIfError(insErr, 'createBatch(fallback)');
                }
                if (row) inserted.push(row);
            }
            return inserted;
        }

        this._throwIfError(error, 'createBatch');
        return data || [];
    }

    /**
     * Señales asociadas a una observación.
     * @param {string} obsId
     * @returns {Promise<object[]>}
     */
    async listSignalsByObservation(obsId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(FIELDS)
            .eq('observation_id', obsId);

        this._throwIfError(error, `listSignalsByObservation(${obsId})`);
        return data || [];
    }

    /**
     * Agregación de señales por item para un RAG (base del recálculo de quórum).
     * Devuelve conteos por polaridad y usuarios distintos, más conteos efectivos
     * ponderados por reputación de usuario (§3.6#2): positivos siempre a peso 1.0
     * (unidireccional), negativos escalados por la confianza del usuario.
     * @param {string} ragId
     * @returns {Promise<Array<{item_id, item_type, polarity, total_weight, distinct_users, pos_effective, neg_effective}>>}
     */
    async aggregateByItem(ragId) {
        // PostgREST no agrega; se trae el conjunto proyectado y se agrega en JS.
        // Excluimos S6/S7/S8: son banderas de sesión (no de ítem) y no deben crear
        // entradas de ledger fantasma en recountQuorum (A5 residual).
        const { data, error } = await this.supabase
            .from(this.table)
            .select('item_id, item_type, polarity, weight, user_id')
            .eq('rag_id', ragId)
            .in('signal_key', ['S1', 'S2', 'S3', 'S4', 'S5']);

        this._throwIfError(error, `aggregateByItem(${ragId})`);

        const rows = data || [];

        // Proxy de reputación por usuario: total de señales S1–S5 aportadas en este RAG.
        const userSignalCount = new Map();
        for (const s of rows) {
            if (!s.user_id) continue;
            userSignalCount.set(s.user_id, (userSignalCount.get(s.user_id) || 0) + 1);
        }

        const map = new Map();
        for (const s of rows) {
            const key = `${s.item_id}::${s.item_type}`;
            if (!map.has(key)) {
                map.set(key, {
                    rag_id: ragId,
                    item_id: s.item_id,
                    item_type: s.item_type,
                    pos_weighted: 0,
                    neg_weighted: 0,
                    pos_users: new Set(),
                    neg_users: new Set(),
                    neg_effective: 0,
                });
            }
            const agg = map.get(key);
            const w = Number(s.weight) || 0;
            if (s.polarity === 'positive') {
                agg.pos_weighted += w;
                if (s.user_id) agg.pos_users.add(s.user_id);
            }
            if (s.polarity === 'negative') {
                agg.neg_weighted += w;
                if (s.user_id && !agg.neg_users.has(s.user_id)) {
                    agg.neg_users.add(s.user_id);
                    // Negativos de usuarios de baja confianza pierden poder (§3.6#2).
                    agg.neg_effective += userConfidenceFactor(userSignalCount.get(s.user_id) || 0);
                }
            }
        }

        return [...map.values()].map((a) => ({
            rag_id: a.rag_id,
            item_id: a.item_id,
            item_type: a.item_type,
            pos_weighted: a.pos_weighted,
            neg_weighted: a.neg_weighted,
            pos_users: a.pos_users.size,
            neg_users: a.neg_users.size,
            // Positivos siempre a peso 1.0 (unidireccional): pos_effective === pos_users.
            pos_effective: a.pos_users.size,
            neg_effective: a.neg_effective,
        }));
    }
}

module.exports = new SignalRepository();
module.exports.userConfidenceFactor = userConfidenceFactor;
module.exports.RELIABILITY_FULL_SIGNALS = RELIABILITY_FULL_SIGNALS;
