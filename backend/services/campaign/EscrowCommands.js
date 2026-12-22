'use strict';

/**
 * @file EscrowCommands.js
 * @description Patrón GoF Command para operaciones atómicas idempotentes de Escrow (CU04).
 * Referencia: Refactor CU04.md §1, §2 y §3.
 *
 * Comandos concretos:
 * - `LockCampaignFundsCommand`: invoca `atomic_lock_campaign_funds` v2.
 * - `SettleCampaignCommand`: valida conservación de fondos e invoca `atomic_settle_campaign` v2.
 * - `RefundExpiredHoldCommand`: invoca `atomic_refund_escrow_hold`.
 */

const defaultCampaignRepository = require('../../repositories/CampaignRepository');
const { Campaign, EscrowHold } = require('../../domain/DomainEntities');

class IEscrowCommand {
    /**
     * @returns {Promise<object>}
     */
    async execute() {
        throw new Error('IEscrowCommand.execute() debe ser implementado.');
    }
}

class LockCampaignFundsCommand extends IEscrowCommand {
    /**
     * @param {{
     *   creatorId: string,
     *   amount: number,
     *   campaignId: string,
     *   campaignRepository?: object
     * }} params
     */
    constructor({ creatorId, amount, campaignId, campaignRepository = defaultCampaignRepository }) {
        super();
        this.creatorId = creatorId;
        this.amount = amount;
        this.campaignId = campaignId;
        this.campaignRepository = campaignRepository;
    }

    async execute() {
        if (!this.amount || this.amount <= 0) {
            const err = new Error('El monto del pool debe ser mayor a 0');
            err.statusCode = 400;
            throw err;
        }

        return Campaign.lockFundsAtomic(
            this.creatorId,
            this.amount,
            this.campaignId,
            { campaignRepository: this.campaignRepository }
        );
    }
}

class SettleCampaignCommand extends IEscrowCommand {
    /**
     * @param {{
     *   campaignId: string,
     *   distributions: Array<{user_id: string, amount: number}>,
     *   creatorId: string,
     *   refund: number,
     *   idempotencyKey?: string,
     *   strategy?: string,
     *   settledBy?: string|null,
     *   lockedPool?: number|null,
     *   campaignRepository?: object
     * }} params
     */
    constructor({
        campaignId,
        distributions,
        creatorId,
        refund,
        idempotencyKey,
        strategy = 'delta_q_proportional_dust_refund',
        settledBy = null,
        lockedPool = null,
        campaignRepository = defaultCampaignRepository,
    }) {
        super();
        this.campaignId = campaignId;
        this.distributions = Array.isArray(distributions) ? distributions : [];
        this.creatorId = creatorId;
        this.refund = Number(refund) || 0;
        this.idempotencyKey = idempotencyKey || `settle-${campaignId}`;
        this.strategy = strategy;
        this.settledBy = settledBy ?? creatorId ?? null;
        this.lockedPool = lockedPool;
        this.campaignRepository = campaignRepository;
    }

    async execute() {
        const sumDistributed = this.distributions.reduce(
            (acc, item) => acc + Math.max(0, Number(item?.amount) || 0),
            0
        );

        if (this.refund < 0) {
            const err = new Error('El reembolso al creador no puede ser negativo.');
            err.statusCode = 400;
            throw err;
        }

        if (this.lockedPool !== null && this.lockedPool !== undefined) {
            const numericLocked = Number(this.lockedPool);
            if (Number.isFinite(numericLocked) && sumDistributed + this.refund > numericLocked) {
                const err = new Error(
                    `Violación de conservación de fondos: distribuido (${sumDistributed}) + reembolso (${this.refund}) excede locked_pool (${numericLocked}).`
                );
                err.statusCode = 400;
                throw err;
            }
        }

        return Campaign.settleAtomic(
            {
                campaignId: this.campaignId,
                distributions: this.distributions,
                creatorId: this.creatorId,
                refund: this.refund,
                idempotencyKey: this.idempotencyKey,
                strategy: this.strategy,
                settledBy: this.settledBy,
            },
            { campaignRepository: this.campaignRepository }
        );
    }
}

class RefundExpiredHoldCommand extends IEscrowCommand {
    /**
     * @param {{ holdId: string, campaignRepository?: object }} params
     */
    constructor({ holdId, campaignRepository = defaultCampaignRepository }) {
        super();
        this.holdId = holdId;
        this.campaignRepository = campaignRepository;
    }

    async execute() {
        if (!this.holdId) {
            const err = new Error('holdId es requerido para reembolsar un escrow hold.');
            err.statusCode = 400;
            throw err;
        }
        return EscrowHold.refundAtomic(this.holdId, {
            campaignRepository: this.campaignRepository,
        });
    }
}

module.exports = {
    IEscrowCommand,
    LockCampaignFundsCommand,
    SettleCampaignCommand,
    RefundExpiredHoldCommand,
};
