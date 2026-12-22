'use strict';

/**
 * @file CampaignStates.js
 * @description Patrón GoF State para el ciclo de vida de una campaña Escrow (CU04).
 * Referencia: Refactor CU04.md §1 y §2.
 *
 * Máquina de estados (5 estados concretos):
 *   InactiveCampaignState ('inactive')
 *     -> ActiveCampaignState ('active' | 'scheduled')
 *     -> EvaluatingCampaignState ('evaluating')
 *     -> SettlingCampaignState ('settling')
 *     -> EndedCampaignState ('ended')
 */

class ICampaignState {
    /**
     * @returns {string}
     */
    getStateName() {
        throw new Error('ICampaignState.getStateName() debe ser implementado.');
    }

    /**
     * @returns {boolean}
     */
    canLockFunds() {
        return false;
    }

    /**
     * @returns {boolean}
     */
    canEvaluate() {
        return false;
    }

    /**
     * @returns {boolean}
     */
    canSettle() {
        return false;
    }

    /**
     * Lista de nombres de estados destino permitidos desde este estado.
     * @returns {string[]}
     */
    getAllowedTransitions() {
        return [];
    }

    /**
     * @param {string|ICampaignState} target
     * @returns {boolean}
     */
    canTransitionTo(target) {
        const targetName = typeof target === 'string' ? target : target?.getStateName?.();
        return this.getAllowedTransitions().includes(targetName);
    }

    /**
     * Valida y ejecuta la transición hacia el estado destino.
     * @param {object} campaign - Entidad/objeto campaña (muta `status` y llama `setState` si existe)
     * @param {string|ICampaignState} targetState
     * @returns {ICampaignState}
     */
    nextState(campaign, targetState) {
        const targetInstance = typeof targetState === 'string'
            ? CampaignStateFactory.fromStatus(targetState)
            : targetState;

        if (!(targetInstance instanceof ICampaignState)) {
            const err = new Error('Estado destino inválido para transición de campaña.');
            err.statusCode = 400;
            throw err;
        }

        const targetName = targetInstance.getStateName();
        if (!this.canTransitionTo(targetName)) {
            const err = new Error(
                `Transición ilegal de campaña: '${this.getStateName()}' -> '${targetName}'.`
            );
            err.statusCode = 409;
            throw err;
        }

        if (campaign && typeof campaign === 'object') {
            campaign.status = targetName;
            if (typeof campaign.setState === 'function') {
                campaign.setState(targetInstance);
            }
        }

        return targetInstance;
    }
}

class InactiveCampaignState extends ICampaignState {
    getStateName() {
        return 'inactive';
    }

    canLockFunds() {
        return true;
    }

    getAllowedTransitions() {
        return ['active', 'scheduled'];
    }
}

class ActiveCampaignState extends ICampaignState {
    /**
     * @param {'active'|'scheduled'} [name='active']
     */
    constructor(name = 'active') {
        super();
        this._name = name === 'scheduled' ? 'scheduled' : 'active';
    }

    getStateName() {
        return this._name;
    }

    canEvaluate() {
        return true;
    }

    canSettle() {
        return true;
    }

    getAllowedTransitions() {
        return ['active', 'evaluating', 'settling'];
    }
}

class EvaluatingCampaignState extends ICampaignState {
    getStateName() {
        return 'evaluating';
    }

    canSettle() {
        return true;
    }

    getAllowedTransitions() {
        return ['settling'];
    }
}

class SettlingCampaignState extends ICampaignState {
    getStateName() {
        return 'settling';
    }

    canSettle() {
        return true;
    }

    getAllowedTransitions() {
        return ['ended'];
    }
}

class EndedCampaignState extends ICampaignState {
    getStateName() {
        return 'ended';
    }

    getAllowedTransitions() {
        return [];
    }
}

class CampaignStateFactory {
    /**
     * Resuelve el objeto `ICampaignState` correspondiente al string de estado en BD.
     * @param {string} status
     * @returns {ICampaignState}
     */
    static fromStatus(status) {
        switch (status) {
            case 'inactive':
                return new InactiveCampaignState();
            case 'active':
                return new ActiveCampaignState('active');
            case 'scheduled':
                return new ActiveCampaignState('scheduled');
            case 'evaluating':
                return new EvaluatingCampaignState();
            case 'settling':
                return new SettlingCampaignState();
            case 'ended':
                return new EndedCampaignState();
            default: {
                const err = new Error(`Estado de campaña desconocido: '${status}'.`);
                err.statusCode = 400;
                throw err;
            }
        }
    }
}

module.exports = {
    ICampaignState,
    InactiveCampaignState,
    ActiveCampaignState,
    EvaluatingCampaignState,
    SettlingCampaignState,
    EndedCampaignState,
    CampaignStateFactory,
};
