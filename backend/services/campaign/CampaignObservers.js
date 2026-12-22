'use strict';

/**
 * @file CampaignObservers.js
 * @description Patrón GoF Observer para efectos colaterales desacoplados del
 * ciclo de vida de campañas Escrow (CU04).
 * Referencia: Refactor CU04.md §1, §2 y §3.
 *
 * Observadores concretos:
 * - `RagCompetitionBadgeObserver` (alias `BadgeObserver`): actualiza `rag_nodes.is_competition` y `competition_prize`.
 * - `PayoutNotificationObserver`: inserta notificaciones `payout` en `notifications` (best-effort).
 * - `ReevaluationJobObserver`: encola el job `reevaluate-campaign` en `JobQueueService`.
 */

const defaultCampaignRepository = require('../../repositories/CampaignRepository');
const { RagNode, Notification } = require('../../domain/DomainEntities');

class ICampaignLifecycleObserver {
    /**
     * @param {'CAMPAIGN_ACTIVATED'|'CAMPAIGN_EVALUATING'|'CAMPAIGN_ENDED'} event
     * @param {object} payload
     * @returns {Promise<void>}
     */
    async onCampaignEvent(event, payload) {
        throw new Error('ICampaignLifecycleObserver.onCampaignEvent() debe ser implementado.');
    }
}

class RagCompetitionBadgeObserver extends ICampaignLifecycleObserver {
    constructor(campaignRepository = defaultCampaignRepository) {
        super();
        this.campaignRepository = campaignRepository;
    }

    async onCampaignEvent(event, payload) {
        if (!payload || !payload.ragId) return;

        if (event === 'CAMPAIGN_ACTIVATED') {
            await RagNode.updateCompetitionBadge(
                payload.ragId,
                true,
                `${payload.prizePool} Créditos`,
                { campaignRepository: this.campaignRepository }
            );
        } else if (event === 'CAMPAIGN_ENDED') {
            await RagNode.updateCompetitionBadge(
                payload.ragId,
                false,
                null,
                { campaignRepository: this.campaignRepository }
            );
        }
    }
}

class PayoutNotificationObserver extends ICampaignLifecycleObserver {
    constructor(campaignRepository = defaultCampaignRepository) {
        super();
        this.campaignRepository = campaignRepository;
    }

    async onCampaignEvent(event, payload) {
        if (event !== 'CAMPAIGN_ENDED') return;
        const distributions = payload?.distributions || [];
        if (distributions.length === 0) return;

        const notifications = distributions
            .filter((d) => d && d.user_id && Number(d.amount) > 0)
            .map((d) =>
                Notification.new({
                    user_id: d.user_id,
                    title: '¡Recompensa Recibida!',
                    message: `Has recibido ${d.amount} créditos por tu contribución en la campaña RAGAS.`,
                    type: 'payout',
                    metadata: {
                        campaign_id: payload.campaignId,
                        rag_id: payload.ragId,
                        amount: d.amount,
                    },
                }).toJSON()
            );

        if (notifications.length === 0) return;

        try {
            await Notification.createMany(notifications, {
                campaignRepository: this.campaignRepository,
            });
        } catch (notifErr) {
            console.warn(
                `[PayoutNotificationObserver] Error best-effort al notificar liquidación de campaña ${payload.campaignId}:`,
                notifErr?.message || notifErr
            );
        }
    }
}

class ReevaluationJobObserver extends ICampaignLifecycleObserver {
    /**
     * @param {object|null} [jobQueueService=null] - Inyección opcional; si es null, se resuelve perezosamente.
     */
    constructor(jobQueueService = null) {
        super();
        this.jobQueueService = jobQueueService;
    }

    _getJobQueue() {
        if (this.jobQueueService) return this.jobQueueService;
        // Resolución perezosa para evitar dependencia circular y respetar mocks tardíos en tests.
        return require('../JobQueueService');
    }

    async onCampaignEvent(event, payload) {
        if (event !== 'CAMPAIGN_EVALUATING') return;
        if (!payload || !payload.campaignId) return;

        const jobQueue = this._getJobQueue();
        await jobQueue.enqueue('reevaluate-campaign', {
            campaignId: payload.campaignId,
            ragId: payload.ragId,
        });
    }
}

module.exports = {
    ICampaignLifecycleObserver,
    RagCompetitionBadgeObserver,
    BadgeObserver: RagCompetitionBadgeObserver,
    PayoutNotificationObserver,
    ReevaluationJobObserver,
};
