'use strict';

/**
 * @file UtilityEvidenceBridge.js
 * @description Observador GoF (Observer) que desacopla CU16 (Feedback explícito)
 *   de los repositorios internos de CU06, canalizando cada `UtilitySignal` aceptada
 *   hacia el contrato canónico `UtilityLedgerService.accumulateEvidence(...)`.
 */

const UtilityLedgerService = require('../UtilityLedgerService');

class IFeedbackObserver {
    /**
     * @param {object} _signal
     * @returns {Promise<any>}
     */
    async onUtilityFeedbackAccepted(_signal) {
        throw new Error('IFeedbackObserver.onUtilityFeedbackAccepted() debe implementarse en la subclase.');
    }
}

class UtilityEvidenceBridge extends IFeedbackObserver {
    /**
     * @param {object} [deps]
     * @param {object} [deps.utilityLedgerService]
     */
    constructor(deps = {}) {
        super();
        this.utilityLedgerService = deps.utilityLedgerService || UtilityLedgerService;
    }

    /**
     * Reenvía la evidencia de la señal persistida a `UtilityLedgerService.accumulateEvidence`.
     * @param {object} signal - { rag_id, item_type, item_id, polarity, weight, user_id }
     * @returns {Promise<{ok:boolean}>}
     */
    async onUtilityFeedbackAccepted(signal) {
        return this.utilityLedgerService.accumulateEvidence(
            signal.rag_id,
            signal.item_type || 'chunk',
            String(signal.item_id),
            signal.polarity,
            Number(signal.weight) || 0.85,
            signal.user_id || null
        );
    }
}

module.exports = {
    IFeedbackObserver,
    UtilityEvidenceBridge,
};
