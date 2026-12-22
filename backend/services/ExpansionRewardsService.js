'use strict';

/**
 * @file ExpansionRewardsService.js
 * @description Recompensas E3: paga al usuario origen de un dato confirmado.
 * Usa la RPC atómica e idempotente `atomic_expansion_reward` (S1).
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §9.
 *
 * NO-NEGOCIABLE: nunca read-modify-write de users.credits desde una ruta.
 * Idempotencia: reference_id = id(confirmación) + índice único parcial.
 */

const supabase = require('../lib/supabase');
const UtilityConfigService = require('./UtilityConfigService');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const logger = require('../lib/logger');

class ExpansionRewardsService {
    /**
     * Paga a los originadores de datos `confirmed` validados independientemente.
     * @param {string} ragId
     * @returns {Promise<{paid:number, skipped:number}>}
     */
    static async payConfirmed(ragId) {
        const advanced = await RagConfigRepository.findAdvanced(ragId);
        const config = UtilityConfigService.mergeDefaults(advanced || {});

        const rewardCents = config.rewardPerConfirmedCents;
        if (!Number.isInteger(rewardCents) || rewardCents <= 0) {
            return { paid: 0, skipped: 0, reason: 'rewardPerConfirmedCents=0' };
        }

        const { data: items } = await supabase
            .from('pending_knowledge_items')
            .select('id, rag_id, user_id, validated_by, reward_paid_at, provenance')
            .eq('rag_id', ragId)
            .eq('status', 'confirmed')
            .not('user_id', 'is', null)
            .is('reward_paid_at', null);

        let paid = 0;
        let skipped = 0;

        for (const item of items || []) {
            if (!this._isIndependentValidation(item)) {
                skipped++;
                continue;
            }

            const { error } = await supabase.rpc('atomic_expansion_reward', {
                p_user_id: item.user_id,
                p_amount: rewardCents,
                p_confirmation_id: item.id,
                p_description: 'Recompensa por dato confirmado',
            });

            if (error) {
                // Si la RPC no está desplegada, no ocultar: relanzar para retry del job.
                logger.warn({ err: error, itemId: item.id }, '[ExpansionRewards] Error pagando recompensa');
                throw error;
            }

            // Sellar reward_paid_at para sacar la fila del índice parcial idx_pending_knowledge_unpaid_confirmed.
            // Best-effort logueado (la idempotencia financiera sigue garantizada por idx_transactions_unique_expansion_reward).
            try {
                const stamp = { reward_paid_at: new Date().toISOString() };
                if (!item.validated_by && item.provenance?.validated_by) {
                    stamp.validated_by = item.provenance.validated_by;
                }
                const updQuery = supabase.from('pending_knowledge_items');
                if (updQuery && typeof updQuery.update === 'function') {
                    const { error: stampErr } = await updQuery.update(stamp).eq('id', item.id);
                    if (stampErr) {
                        logger.warn({ err: stampErr, itemId: item.id }, '[ExpansionRewards] Error sellando reward_paid_at');
                    }
                }
            } catch (stampErr) {
                logger.warn({ err: stampErr, itemId: item.id }, '[ExpansionRewards] Error sellando reward_paid_at');
            }

            paid++;
        }

        return { paid, skipped };
    }

    /**
     * Anti-colusión: la validación debe venir de otro usuario ≠ originador.
     * Lee la columna SQL `validated_by` con fallback a `provenance.validated_by`.
     * @param {object} item
     * @returns {boolean}
     */
    static _isIndependentValidation(item) {
        const origin = item.user_id;
        const validatedBy = item.validated_by || item.provenance?.validated_by;
        if (!validatedBy) return false; // sin validación independiente explícita → no pagar
        return validatedBy !== origin;
    }
}

module.exports = ExpansionRewardsService;
