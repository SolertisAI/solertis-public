'use strict';

/**
 * @file ContributionStates.js
 * @description Patrón State (`IContributionState`) para el ciclo de vida de una
 * contribución RLHF (CU14).
 *
 * Estados persistentes alineados con el CHECK de BD:
 *   'pending' | 'ingesting' | 'approved' | 'rejected'
 * más estado intermedio de evaluación en memoria (`EvaluatingState`).
 */

class IContributionState {
    getStateName() {
        throw new Error('IContributionState.getStateName() debe ser implementado.');
    }

    /**
     * Indica si la transición al estado destino es válida.
     * @param {string} targetStatus
     * @returns {boolean}
     */
    canTransitionTo(/* targetStatus */) {
        return false;
    }

    /**
     * Evalúa el impacto (ΔQ) y determina el estado siguiente.
     * @param {object} contribution
     * @param {number} deltaQ
     * @returns {{ nextStatus: string, nextState: IContributionState }}
     */
    evaluateImpact(/* contribution, deltaQ */) {
        const err = new Error(`No se puede evaluar impacto desde el estado '${this.getStateName()}'.`);
        err.statusCode = 409;
        err.code = 'INVALID_STATE_TRANSITION';
        throw err;
    }

    /**
     * Indica si la contribución en este estado es elegible para liquidación de recompensa.
     * @returns {boolean}
     */
    canSettleReward() {
        return false;
    }
}

class PendingState extends IContributionState {
    getStateName() {
        return 'pending';
    }

    canTransitionTo(targetStatus) {
        return ['ingesting', 'evaluating', 'approved', 'rejected'].includes(targetStatus);
    }

    evaluateImpact(contribution, deltaQ, { rejectNegative = false } = {}) {
        const nextState = rejectNegative && Number(deltaQ) < 0
            ? new RejectedState()
            : new ApprovedState();
        if (contribution && typeof contribution.setState === 'function') {
            contribution.setState(nextState);
        }
        return { nextStatus: nextState.getStateName(), nextState };
    }
}

class IngestingState extends IContributionState {
    getStateName() {
        return 'ingesting';
    }

    canTransitionTo(targetStatus) {
        return ['evaluating', 'approved', 'rejected'].includes(targetStatus);
    }

    evaluateImpact(contribution, deltaQ, { rejectNegative = false } = {}) {
        const nextState = rejectNegative && Number(deltaQ) < 0
            ? new RejectedState()
            : new ApprovedState();
        if (contribution && typeof contribution.setState === 'function') {
            contribution.setState(nextState);
        }
        return { nextStatus: nextState.getStateName(), nextState };
    }
}

class EvaluatingState extends IContributionState {
    getStateName() {
        return 'evaluating';
    }

    canTransitionTo(targetStatus) {
        return ['approved', 'rejected'].includes(targetStatus);
    }

    evaluateImpact(contribution, deltaQ, { rejectNegative = false } = {}) {
        const nextState = rejectNegative && Number(deltaQ) < 0
            ? new RejectedState()
            : new ApprovedState();
        if (contribution && typeof contribution.setState === 'function') {
            contribution.setState(nextState);
        }
        return { nextStatus: nextState.getStateName(), nextState };
    }
}

class ApprovedState extends IContributionState {
    getStateName() {
        return 'approved';
    }

    canTransitionTo() {
        return false;
    }

    evaluateImpact(contribution) {
        // Idempotente si ya está aprobada
        return { nextStatus: 'approved', nextState: this, idempotent: true };
    }

    canSettleReward() {
        return true;
    }
}

class RejectedState extends IContributionState {
    getStateName() {
        return 'rejected';
    }

    canTransitionTo() {
        return false;
    }

    canSettleReward() {
        return false;
    }
}

const ContributionStateFactory = {
    fromStatus(status) {
        switch (status) {
            case 'pending':
                return new PendingState();
            case 'ingesting':
                return new IngestingState();
            case 'evaluating':
                return new EvaluatingState();
            case 'approved':
                return new ApprovedState();
            case 'rejected':
                return new RejectedState();
            default:
                return new PendingState();
        }
    },
};

module.exports = {
    IContributionState,
    PendingState,
    PendingContributionState: PendingState,
    IngestingState,
    EvaluatingState,
    ApprovedState,
    ApprovedContributionState: ApprovedState,
    RejectedState,
    RejectedContributionState: RejectedState,
    ContributionStateFactory,
};
