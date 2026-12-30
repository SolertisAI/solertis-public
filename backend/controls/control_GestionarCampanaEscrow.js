'use strict';

/**
 * @file control_GestionarCampanaEscrow.js
 * @description Controlador de caso de uso BCE de Fabricación Pura para CU04:
 * Crear, Financiar, Reconciliar y Liquidar Campañas de Recompensas en Escrow.
 * Referencia: Refactor CU04.md §1, §2 y §3.
 *
 * Orquesta:
 * - State (`ICampaignState`: Inactive -> Active -> Evaluating -> Settling -> Ended)
 * - Strategy (`DeltaQProportionalDustRefundStrategy`)
 * - Command (`LockCampaignFundsCommand`, `SettleCampaignCommand`)
 * - Observer (`RagCompetitionBadgeObserver`, `PayoutNotificationObserver`, `ReevaluationJobObserver`)
 * - Repository (`CampaignRepository`)
 */

const defaultCampaignRepository = require('../repositories/CampaignRepository');
const logger = require('../lib/logger');
const {
    RagNode,
    Campaign,
    Contribution,
} = require('../domain/DomainEntities');
const {
    InactiveCampaignState,
    CampaignStateFactory,
} = require('../services/campaign/CampaignStates');
const {
    DeltaQProportionalDustRefundStrategy,
} = require('../services/campaign/DeltaQProportionalDustRefundStrategy');
const {
    RagCompetitionBadgeObserver,
    PayoutNotificationObserver,
    ReevaluationJobObserver,
} = require('../services/campaign/CampaignObservers');
const {
    LockCampaignFundsCommand,
    SettleCampaignCommand,
} = require('../services/campaign/EscrowCommands');
const catalogReadCacheProxy = require('../proxies/CatalogReadCacheProxy');

// Límite de reintentos de la Rama 2 antes de dejar envejecer la campaña hacia Rama 3.
const MAX_REEVAL_RETRIES = 2;
const MAX_PRIZE_POOL = 10_000_000;

class ControlGestionarCampanaEscrow {
    /**
     * @param {object} [deps]
     * @param {object} [deps.campaignRepository]
     * @param {object} [deps.settlementStrategy]
     * @param {Array<object>} [deps.observers]
     */
    constructor({
        campaignRepository = defaultCampaignRepository,
        settlementStrategy = new DeltaQProportionalDustRefundStrategy(),
        observers = null,
    } = {}) {
        this.campaignRepository = campaignRepository;
        this.settlementStrategy = settlementStrategy;
        this.observers = [];

        const initialObservers = observers || [
            new RagCompetitionBadgeObserver(this.campaignRepository),
            new PayoutNotificationObserver(this.campaignRepository),
            new ReevaluationJobObserver(),
        ];

        for (const obs of initialObservers) {
            this.attachObserver(obs);
        }
    }

    /**
     * Registra un observador de ciclo de vida de campaña.
     * @param {object} observer
     */
    attachObserver(observer) {
        if (observer && typeof observer.onCampaignEvent === 'function') {
            this.observers.push(observer);
        }
    }

    /**
     * Notifica secuencialmente a todos los observadores registrados.
     * @param {'CAMPAIGN_ACTIVATED'|'CAMPAIGN_EVALUATING'|'CAMPAIGN_ENDED'} event
     * @param {object} payload
     * @returns {Promise<void>}
     */
    async notifyObservers(event, payload) {
        for (const observer of this.observers) {
            await observer.onCampaignEvent(event, payload);
        }
    }

    /**
     * CU04 — Flujo 1: Crea una campaña en estado `inactive`, bloquea atómicamente los fondos
     * del creador en Escrow mediante `LockCampaignFundsCommand` (`atomic_lock_campaign_funds` v2)
     * y notifica a los observadores si la campaña queda activa.
     *
     * @param {string} ragId
     * @param {string} startDate
     * @param {string} endDate
     * @param {number} prizePool
     * @param {string} requestorId
     * @returns {Promise<object>}
     */
    async ejecutarCrearCampana(ragId, startDate, endDate, prizePool, requestorId) {
        const parsedStart = Date.parse(startDate);
        const parsedEnd = Date.parse(endDate);
        if (
            !ragId ||
            !startDate ||
            !endDate ||
            !Number.isFinite(parsedStart) ||
            !Number.isFinite(parsedEnd) ||
            parsedStart >= parsedEnd ||
            typeof prizePool !== 'number' ||
            !Number.isFinite(prizePool) ||
            prizePool <= 0 ||
            prizePool > MAX_PRIZE_POOL
        ) {
            const err = new Error('Parámetros de campaña inválidos o incompletos (prizePool debe ser finito entre 1 y 10,000,000 y startDate < endDate).');
            err.statusCode = 400;
            throw err;
        }

        const repoOpts = { campaignRepository: this.campaignRepository };

        // 1. Validar existencia del RAG y ownership estricto a través de la entidad RagNode (T4)
        const rag = await RagNode.findById(ragId, repoOpts);
        if (!rag) {
            const err = new Error('RAG no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        if (rag.creator_id !== requestorId) {
            const err = new Error('No autorizado: Solo el creador del RAG puede iniciar una campaña.');
            err.statusCode = 403;
            throw err;
        }

        // 2. Verificar que no exista campaña activa/programada/en evaluación/en liquidación
        const activeCampaigns = await Campaign.findActiveByRag(ragId, repoOpts);
        if (activeCampaigns.length > 0) {
            const err = new Error('Ya existe una campaña activa o programada para este RAG node.');
            err.statusCode = 409;
            throw err;
        }

        // 3. Denormalizar reference_model_id y crear entidad Campaign en estado inicial 'inactive'
        const referenceModelId = await RagNode.getReferenceModelId(ragId, repoOpts);

        const campaign = await Campaign.create(
            {
                rag_id: ragId,
                creator_id: requestorId,
                start_date: startDate,
                end_date: endDate,
                prize_pool: prizePool,
                locked_pool: 0,
                status: 'inactive',
                reference_model_id: referenceModelId,
                settlement_strategy: this.settlementStrategy.getStrategyName(),
            },
            repoOpts
        );

        // 4. Patrón State + Command: validar estado inicial y bloquear fondos atómicamente
        const initialState = new InactiveCampaignState();
        campaign.setState(initialState);
        if (!initialState.canLockFunds()) {
            const err = new Error('El estado actual de la campaña no permite bloquear fondos.');
            err.statusCode = 409;
            throw err;
        }

        const lockCommand = new LockCampaignFundsCommand({
            creatorId: requestorId,
            amount: prizePool,
            campaignId: campaign.id,
            campaignRepository: this.campaignRepository,
        });

        try {
            await lockCommand.execute();
        } catch (lockErr) {
            // Rollback compensatorio del registro 'inactive' recién creado a través de Campaign
            await Campaign.delete(campaign.id, repoOpts);
            throw lockErr;
        }

        // 5. Recargar campaña actualizada por la RPC y validar transición de estado
        const updatedCampaign = await Campaign.findById(campaign.id, repoOpts);

        if (updatedCampaign && (updatedCampaign.status === 'active' || updatedCampaign.status === 'scheduled')) {
            initialState.nextState(updatedCampaign, updatedCampaign.status);
        }

        // 6. Patrón Observer: activar insignia de competición si quedó 'active'
        if (updatedCampaign && updatedCampaign.status === 'active') {
            await this.notifyObservers('CAMPAIGN_ACTIVATED', {
                campaignId: updatedCampaign.id,
                ragId,
                prizePool,
            });
        }

        await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
        return updatedCampaign;
    }

    /**
     * CU04 — Flujo 3: Liquida una campaña atómicamente desde `active`, `evaluating` o `settling`,
     * calcula recompensas vía `ISettlementStrategy`, ejecuta `SettleCampaignCommand`
     * (`atomic_settle_campaign` v2) y dispara observadores de cierre/notificación.
     *
     * @param {string} campaignId
     * @param {string|null} requestorId - `null` solo para callers internos de reconciliación
     * @param {object} [options={}]
     * @param {string} [options.idempotencyKey]
     * @returns {Promise<object>}
     */
    async ejecutarLiquidarCampana(campaignId, requestorId, options = {}) {
        const idempotencyKey = options.idempotencyKey || `settle-${campaignId}`;
        const repoOpts = { campaignRepository: this.campaignRepository };

        // 1. Bloqueo optimista y ownership atómico → 'settling' a través de Campaign
        const campaign = await Campaign.updateStatus(campaignId, 'settling', requestorId, repoOpts);
        if (!campaign) {
            const err = new Error(
                'La campaña no se encuentra activa, no está autorizado o ya está en proceso de liquidación.'
            );
            err.statusCode = 403;
            throw err;
        }

        // 2. Validar máquina de estados en 'settling'
        const currentState = CampaignStateFactory.fromStatus(campaign.status);
        if (!currentState.canSettle()) {
            const err = new Error(`La campaña en estado '${currentState.getStateName()}' no puede liquidarse.`);
            err.statusCode = 409;
            throw err;
        }

        // 3. Obtener contribuciones aprobadas y aún no liquidadas a través de Contribution
        const contributions = await Contribution.findApprovedByCampaign(campaign, repoOpts);

        // 4. Patrón Strategy: reparto entero con conservación exacta de fondos
        const hasLockedPool =
            campaign.locked_pool !== undefined &&
            campaign.locked_pool !== null &&
            Number(campaign.locked_pool) > 0;
        const effectivePool = hasLockedPool ? Number(campaign.locked_pool) : Number(campaign.prize_pool || 0);

        const { distributions, refund, totalAllocated, strategy } = this.settlementStrategy.calculate(
            effectivePool,
            contributions
        );

        // 5. Patrón Command: liquidación atómica v2 en BD (crea campaign_settlement_ledger)
        const settleCommand = new SettleCampaignCommand({
            campaignId,
            distributions,
            creatorId: campaign.creator_id,
            refund,
            idempotencyKey,
            strategy,
            settledBy: requestorId || campaign.creator_id || null,
            lockedPool: hasLockedPool ? Number(campaign.locked_pool) : null,
            campaignRepository: this.campaignRepository,
        });

        const settlementResult = await settleCommand.execute();

        // 6. Transición formal Settling -> Ended
        currentState.nextState(campaign, 'ended');

        // 7. Patrón Observer: limpiar insignia de competición y emitir notificaciones
        await this.notifyObservers('CAMPAIGN_ENDED', {
            campaignId,
            ragId: campaign.rag_id,
            distributions,
            refund,
            totalAllocated,
        });

        await catalogReadCacheProxy.invalidateCatalog().catch(() => {});

        return {
            campaignId,
            status: 'ended',
            distributed: totalAllocated,
            refunded: refund,
            distributions,
            settlement: settlementResult,
        };
    }

    /**
     * CU04 — Flujo 2: Reconciliación periódica de campañas expiradas o estancadas.
     * - Rama 1: `active`/`scheduled` expiradas -> `evaluating` + `CAMPAIGN_EVALUATING` (encola job).
     * - Rama 2: `evaluating` atascadas 15-30 min -> resetea `updated_at` + re-encola job.
     * - Rama 3: `evaluating` atascadas > 30 min -> fallback forzado vía `ejecutarLiquidarCampana`.
     *
     * @returns {Promise<{ transitionedToEvaluating: number, retriedEvaluating: number, forceSettled: number }>}
     */
    async reconciliarCampanasExpiradas() {
        const now = new Date();
        const nowMs = now.getTime();
        const nowIso = now.toISOString();
        const min15agoMs = nowMs - 15 * 60 * 1000;
        const min30agoMs = nowMs - 30 * 60 * 1000;
        const repoOpts = { campaignRepository: this.campaignRepository };

        let transitionedToEvaluating = 0;
        let retriedEvaluating = 0;
        let forceSettled = 0;

        // 1 única llamada (RPC get_reconcilable_campaigns con fallback a 1 query `.in()`).
        const candidates = await this.campaignRepository.getReconcilableCampaigns();
        if (!Array.isArray(candidates) || candidates.length === 0) {
            return { transitionedToEvaluating, retriedEvaluating, forceSettled };
        }

        for (const camp of candidates) {
            const status = camp.status;
            const endDateMs = camp.end_date ? new Date(camp.end_date).getTime() : null;
            const updatedAtMs = camp.updated_at ? new Date(camp.updated_at).getTime() : null;
            const retryCount = Number(camp.reeval_retry_count || 0);

            // Rama 1: `active`/`scheduled` con end_date vencida -> evaluating + enqueue.
            if ((status === 'active' || status === 'scheduled') && endDateMs !== null && endDateMs <= nowMs) {
                const state = CampaignStateFactory.fromStatus(status);
                if (!state.canEvaluate()) continue;
                state.nextState(camp, 'evaluating');
                await Campaign.updateStatus(camp.id, 'evaluating', null, repoOpts);
                await this.notifyObservers('CAMPAIGN_EVALUATING', {
                    campaignId: camp.id,
                    ragId: camp.rag_id,
                });
                transitionedToEvaluating += 1;
                continue;
            }

            // Rama 3 (disjunta estricta): evaluating atascada > 30 min -> liquidación forzada.
            if (status === 'evaluating' && updatedAtMs !== null && updatedAtMs <= min30agoMs) {
                try {
                    await this.ejecutarLiquidarCampana(camp.id, null);
                    forceSettled += 1;
                } catch (settleErr) {
                    logger.error(
                        { campaignId: camp.id, err: settleErr.message },
                        '[control_GestionarCampanaEscrow] Fallback forzado fallido'
                    );
                }
                continue;
            }

            // Rama 2 (disjunta estricta): evaluating atascada 15-30 min -> reintento con contador.
            if (status === 'evaluating' && updatedAtMs !== null && updatedAtMs > min30agoMs && updatedAtMs <= min15agoMs) {
                // Romper el bucle infinito: tras MAX_REEVAL_RETRIES reintentos se deja de
                // refrescar `updated_at` para que la campaña envejezca y caiga en Rama 3.
                if (retryCount >= MAX_REEVAL_RETRIES) {
                    logger.warn(
                        { campaignId: camp.id, retryCount },
                        '[control_GestionarCampanaEscrow] Campaña agotó reintentos; se dejará envejecer hacia Rama 3'
                    );
                    continue;
                }
                await Campaign.touchUpdatedAt(camp.id, nowIso, repoOpts, { reeval_retry_count: retryCount + 1 });
                await this.notifyObservers('CAMPAIGN_EVALUATING', {
                    campaignId: camp.id,
                    ragId: camp.rag_id,
                    retry: true,
                });
                retriedEvaluating += 1;
            }
        }

        if (transitionedToEvaluating > 0) {
            await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
        }

        if (transitionedToEvaluating > 0 || retriedEvaluating > 0 || forceSettled > 0) {
            logger.info(
                { transitionedToEvaluating, retriedEvaluating, forceSettled },
                '[control_GestionarCampanaEscrow] Reconciliación de campañas completada'
            );
        }

        return { transitionedToEvaluating, retriedEvaluating, forceSettled };
    }

    /**
     * Consulta la campaña más reciente de un nodo RAG con proyección segura (`CAMPAIGN_SAFE_FIELDS`).
     * @param {string} ragId
     * @returns {Promise<object|null>}
     */
    async obtenerCampanaActivaPorRag(ragId) {
        const supabase = this.campaignRepository?.supabase || require('../lib/supabase');
        return Campaign.findLatestSafeByRag(ragId, { supabase });
    }
}

const defaultInstance = new ControlGestionarCampanaEscrow();
defaultInstance.ControlGestionarCampanaEscrow = ControlGestionarCampanaEscrow;

module.exports = defaultInstance;
