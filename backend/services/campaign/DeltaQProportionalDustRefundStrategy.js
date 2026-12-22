'use strict';

/**
 * @file DeltaQProportionalDustRefundStrategy.js
 * @description Patrón GoF Strategy para cálculo de distribución de recompensas en CU04.
 * Referencia: Refactor CU04.md §1 y §2.
 *
 * Invariante financiera estricta:
 *   sum(distributions.amount) + refund === Math.floor(prizePool)
 */

class ISettlementStrategy {
    /**
     * Nombre canónico persistido en `campaigns.settlement_strategy` y
     * `campaign_settlement_ledger.strategy_used`.
     * @returns {string}
     */
    getStrategyName() {
        throw new Error('ISettlementStrategy.getStrategyName() debe ser implementado.');
    }

    /**
     * @param {number} prizePool
     * @param {Array<{user_id: string, delta_q: number|string}>} contributions
     * @returns {{ distributions: Array<{user_id: string, amount: number}>, refund: number, totalAllocated: number, strategy: string }}
     */
    calculate(prizePool, contributions) {
        throw new Error('ISettlementStrategy.calculate() debe ser implementado.');
    }
}

class DeltaQProportionalDustRefundStrategy extends ISettlementStrategy {
    getStrategyName() {
        return 'delta_q_proportional_dust_refund';
    }

    /**
     * Calcula distribuciones proporcionales en créditos enteros exactos.
     * Usa `Math.floor` para cada payout y asigna el remanente (dust) al refund del creador,
     * garantizando conservación exacta de fondos: `totalAllocated + refund === intPrizePool`.
     *
     * @param {number} prizePool - Total de créditos del prize pool (entero o float truncado con floor)
     * @param {Array<{user_id: string, delta_q: number|string}>} contributions - Contribuciones aprobadas
     * @returns {{ distributions: Array<{user_id: string, amount: number}>, refund: number, totalAllocated: number, strategy: string }}
     */
    calculate(prizePool, contributions) {
        const numericPool = Number(prizePool);
        const intPrizePool = Number.isFinite(numericPool) ? Math.max(0, Math.floor(numericPool)) : 0;
        const strategy = this.getStrategyName();

        if (intPrizePool <= 0 || !Array.isArray(contributions) || contributions.length === 0) {
            return { distributions: [], refund: intPrizePool, totalAllocated: 0, strategy };
        }

        const userDeltas = new Map();
        let totalDeltaQ = 0.0;

        for (const c of contributions) {
            if (!c || !c.user_id) continue;
            const delta = parseFloat(c.delta_q);
            if (Number.isFinite(delta) && delta > 0) {
                userDeltas.set(c.user_id, (userDeltas.get(c.user_id) || 0) + delta);
                totalDeltaQ += delta;
            }
        }

        if (totalDeltaQ <= 0) {
            return { distributions: [], refund: intPrizePool, totalAllocated: 0, strategy };
        }

        const distributions = [];
        let totalAllocated = 0;

        for (const [userId, delta] of userDeltas.entries()) {
            const share = delta / totalDeltaQ;
            const rawPayout = Math.floor(intPrizePool * share);
            const remaining = intPrizePool - totalAllocated;
            const payout = Math.max(0, Math.min(rawPayout, remaining));
            distributions.push({ user_id: userId, amount: payout });
            totalAllocated += payout;
        }

        const refund = intPrizePool - totalAllocated;

        return { distributions, refund, totalAllocated, strategy };
    }
}

module.exports = {
    ISettlementStrategy,
    DeltaQProportionalDustRefundStrategy,
};
