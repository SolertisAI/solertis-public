'use strict';

/**
 * @file RewardStrategies.js
 * @description Patrón Strategy (`IRewardStrategy`) para cálculo de puntos/recompensas
 * de contribuciones aprobadas en campañas RLHF (CU14).
 */

class IRewardStrategy {
    constructor(name) {
        this.name = name || 'base_reward_strategy';
    }

    /**
     * Calcula los créditos/puntos correspondientes a una contribución aprobada.
     * @param {number} deltaQ - Semantic Lift obtenido
     * @param {number} prizePool - Pool disponible de la campaña
     * @param {object} [context] - Contexto adicional (ej. totalPositiveDeltaQ)
     * @returns {number}
     */
    calculatePoints(/* deltaQ, prizePool, context */) {
        throw new Error('IRewardStrategy.calculatePoints() debe ser implementado.');
    }
}

/**
 * Recompensa proporcional al Semantic Lift (ΔQ) respecto del pool de la campaña.
 */
class DeltaQRewardStrategy extends IRewardStrategy {
    constructor() {
        super('delta_q_proportional');
    }

    calculatePoints(deltaQ, prizePool, context = {}) {
        const dq = Number(deltaQ) || 0;
        const pool = Math.max(0, Number(prizePool) || 0);
        if (dq <= 0 || pool <= 0) return 0;

        const totalDeltaQ = Number(context.totalPositiveDeltaQ) || 0;
        const ratio = totalDeltaQ > 0 ? Math.min(1, dq / totalDeltaQ) : Math.min(1, dq);
        return Math.round(pool * ratio * 10000) / 10000;
    }
}

/**
 * Recompensa fija por contribución aprobada (acotada al prizePool disponible).
 */
class FlatRewardStrategy extends IRewardStrategy {
    constructor(flatAmount = 10) {
        super('flat_contribution');
        this.flatAmount = Math.max(0, Number(flatAmount) || 0);
    }

    calculatePoints(deltaQ, prizePool) {
        const dq = Number(deltaQ) || 0;
        const pool = Math.max(0, Number(prizePool) || 0);
        if (dq <= 0 || pool <= 0) return 0;
        return Math.min(this.flatAmount, pool);
    }
}

module.exports = {
    IRewardStrategy,
    DeltaQRewardStrategy,
    DeltaQProportionalStrategy: DeltaQRewardStrategy,
    FlatRewardStrategy,
    FlatContributionStrategy: FlatRewardStrategy,
};
