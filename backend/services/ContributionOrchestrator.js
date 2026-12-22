'use strict';

/**
 * @file ContributionOrchestrator.js
 * @description Orquestador de métricas y recompensas para contribuciones RLHF (CU14).
 *
 * Patrones GoF aplicados:
 *  - State (`IContributionState`): valida la transición `pending | ingesting -> approved | rejected`.
 *  - Observer (`IContributionObserver`): notifica a `BadgeRewardObserver` y `CampaignEscrowObserver`.
 *  - Strategy (`IRewardStrategy`): `CampaignEscrowObserver` estima puntos con `DeltaQRewardStrategy`
 *    o `FlatRewardStrategy`. La liquidación monetaria definitiva se realiza de forma atómica al cierre
 *    de la campaña vía `atomic_settle_campaign` (anti-doble-recompensa).
 *
 * Persistencia atómica:
 *  - Invoca `atomic_approve_and_record_contribution(p_contribution_id, p_delta_q, p_evaluation_model_id, p_expected_version)`
 *    verificando explícitamente `{ data, error }` (nunca `.catch()`).
 */

const supabase = require('../lib/supabase');
const logger = require('../lib/logger');
const { ContributionStateFactory } = require('./contributions/ContributionStates');
const { DeltaQRewardStrategy } = require('./contributions/RewardStrategies');

class IContributionObserver {
    async onContributionEvaluated(/* eventPayload */) {
        throw new Error('IContributionObserver.onContributionEvaluated() debe ser implementado.');
    }
}

class BadgeRewardObserver extends IContributionObserver {
    constructor(badgeService = null) {
        super();
        this.badgeService = badgeService;
    }

    async onContributionEvaluated(eventPayload) {
        const { userId, deltaQ, nextState } = eventPayload;
        if (!userId || !nextState?.canSettleReward?.() || !(Number(deltaQ) > 0)) {
            return { awarded: false };
        }
        const svc = this.badgeService || require('./BadgeService');
        if (typeof svc.awardBadge === 'function') {
            await svc.awardBadge(userId, 'QUALITY_CONTRIBUTOR');
            return { awarded: true, badgeType: 'QUALITY_CONTRIBUTOR' };
        }
        return { awarded: false };
    }
}

class CampaignEscrowObserver extends IContributionObserver {
    constructor(rewardStrategy = new DeltaQRewardStrategy()) {
        super();
        this.rewardStrategy = rewardStrategy;
    }

    setRewardStrategy(strategy) {
        if (!strategy || typeof strategy.calculatePoints !== 'function') {
            throw new Error('Estrategia de recompensa inválida.');
        }
        this.rewardStrategy = strategy;
    }

    /**
     * Calcula los puntos estimados con `IRewardStrategy`.
     * Nota de arquitectura (CU14 / CU04): la acreditación real de créditos sobre `users.credits`
     * y `campaign_settlement_ledger` se ejecuta atómicamente al cierre de la campaña mediante
     * `atomic_settle_campaign` (que sella `reward_settled_at` y `settlement_id`), evitando
     * doble acreditación.
     */
    async onContributionEvaluated(eventPayload) {
        const { campaignId, deltaQ, prizePool = 0, nextState } = eventPayload;
        if (!campaignId || !nextState?.canSettleReward?.() || !(Number(deltaQ) > 0)) {
            return { settled: false, estimatedPoints: 0 };
        }
        const estimatedPoints = this.rewardStrategy.calculatePoints(deltaQ, prizePool, eventPayload);
        return {
            settled: false,
            settlementMode: 'deferred_campaign_settlement',
            strategy: this.rewardStrategy.name,
            estimatedPoints,
        };
    }
}

class ContributionOrchestrator {
    constructor(deps = {}) {
        this.supabaseClient = deps.supabase || supabase;
        this.observers = deps.observers || [
            new BadgeRewardObserver(deps.badgeService),
            new CampaignEscrowObserver(deps.rewardStrategy || new DeltaQRewardStrategy()),
        ];
    }

    attachObserver(observer) {
        if (observer && typeof observer.onContributionEvaluated === 'function') {
            if (!this.observers.includes(observer)) {
                this.observers.push(observer);
            }
        }
        return this;
    }

    async notifyObservers(eventPayload) {
        const results = [];
        for (const observer of this.observers) {
            try {
                const res = await observer.onContributionEvaluated(eventPayload);
                results.push({ observer: observer.constructor?.name || 'observer', ok: true, result: res });
            } catch (err) {
                logger.warn(
                    { err: err.message, contributionId: eventPayload?.contributionId },
                    '[ContributionOrchestrator] Error en observador post-evaluación (no crítico)'
                );
                results.push({ observer: observer.constructor?.name || 'observer', ok: false, error: err.message });
            }
        }
        return results;
    }

    /**
     * Procesa las nuevas métricas RAGAS, persiste `delta_q` y `evaluation_model_id`
     * atómicamente vía RPC `atomic_approve_and_record_contribution` y notifica observadores.
     */
    async processNewMetrics({
        contributionId,
        userId = null,
        campaignId = null,
        deltaQ = 0,
        newGlobalMetrics = null,
        evaluationModelId = null,
        expectedVersion = null,
        currentStatus = 'ingesting',
        prizePool = 0,
    }) {
        if (!contributionId) return null;

        const state = ContributionStateFactory.fromStatus(currentStatus);
        const { nextStatus, nextState } = state.evaluateImpact(null, deltaQ);

        const numericDeltaQ = Number(deltaQ) || 0;

        const { data: rpcData, error: rpcError } = await this.supabaseClient.rpc(
            'atomic_approve_and_record_contribution',
            {
                p_contribution_id: contributionId,
                p_delta_q: numericDeltaQ,
                p_evaluation_model_id: evaluationModelId || null,
                p_expected_version: expectedVersion ?? null,
            }
        );

        if (rpcError) {
            logger.error(
                { err: rpcError.message, contributionId },
                '[ContributionOrchestrator] Error en RPC atomic_approve_and_record_contribution'
            );
            throw new Error(`Error aprobando contribución ${contributionId}: ${rpcError.message}`);
        }

        if (rpcData && rpcData.success === false) {
            if (rpcData.code === 'VERSION_CONFLICT') {
                const err = new Error(rpcData.message || 'Conflicto de versión al aprobar contribución.');
                err.statusCode = 409;
                err.code = 'VERSION_CONFLICT';
                err.currentVersion = rpcData.current_version;
                throw err;
            }
            const err = new Error(rpcData.message || 'No se pudo aprobar la contribución.');
            err.statusCode = 400;
            throw err;
        }

        // Asegurar vinculación de campaign_id si se proveyó y no estaba en la RPC
        if (campaignId && !rpcData?.idempotent) {
            await this.supabaseClient
                .from('contributions')
                .update({ campaign_id: campaignId })
                .eq('id', contributionId)
                .is('campaign_id', null);
        }

        const observerResults = await this.notifyObservers({
            contributionId,
            userId,
            campaignId,
            deltaQ: numericDeltaQ,
            newGlobalMetrics,
            evaluationModelId,
            nextStatus,
            nextState,
            prizePool,
        });

        return {
            contributionId,
            status: nextStatus,
            deltaQ: numericDeltaQ,
            evaluationModelId: evaluationModelId || null,
            stateVersion: rpcData?.state_version ?? null,
            idempotent: rpcData?.idempotent === true,
            observerResults,
        };
    }
}

const defaultInstance = new ContributionOrchestrator();

module.exports = defaultInstance;
module.exports.ContributionOrchestrator = ContributionOrchestrator;
module.exports.IContributionObserver = IContributionObserver;
module.exports.BadgeRewardObserver = BadgeRewardObserver;
module.exports.CampaignEscrowObserver = CampaignEscrowObserver;
