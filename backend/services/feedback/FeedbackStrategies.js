'use strict';

/**
 * @file FeedbackStrategies.js
 * @description Estrategias GoF (Strategy) por canal de feedback para CU16:
 *   - `RagUtilityFeedbackStrategy`: persiste señal `S5` (`source: 'user_declared'`,
 *     `weight: 0.85`) en `utility_signals` y traduce Postgres `23505` (`uq_utility_signals_user_feedback`)
 *     a `409 Conflict`.
 *   - `DocsFeedbackStrategy`: persiste feedback en `docs_feedback` e invalida/recalcula
 *     estadísticas vía `DocFeedbackService` (SQL push-down + `RedisCache`).
 */

const SignalRepository = require('../../repositories/SignalRepository');
const DocFeedbackService = require('../DocFeedbackService');
const { FeedbackDeduplicationGuard } = require('./FeedbackGuardChain');

const FEEDBACK_WEIGHT = 0.85;

class IFeedbackChannelStrategy {
    /**
     * @param {object} _payload
     * @param {object} _context
     * @returns {Promise<any>}
     */
    async process(_payload, _context) {
        throw new Error('IFeedbackChannelStrategy.process() debe implementarse en la subclase.');
    }
}

class RagUtilityFeedbackStrategy extends IFeedbackChannelStrategy {
    /**
     * @param {object} [deps]
     * @param {object} [deps.signalRepository]
     */
    constructor(deps = {}) {
        super();
        this.signalRepository = deps.signalRepository || SignalRepository;
    }

    /**
     * Persiste la señal `S5` declarada por el usuario.
     * @param {{itemId:string, polarity:'positive'|'negative', itemType?:string, signalKey?:string, weight?:number}} payload
     * @param {{ragId:string, userId:string}} context
     * @returns {Promise<object>} Señal creada
     */
    async process(payload, context) {
        const signal = {
            observation_id: null,
            rag_id: context.ragId,
            user_id: context.userId || null,
            item_id: String(payload.itemId),
            item_type: payload.itemType || 'chunk',
            signal_key: payload.signalKey || 'S5',
            polarity: payload.polarity,
            weight: payload.weight ?? FEEDBACK_WEIGHT,
            source: 'user_declared',
            created_at: new Date().toISOString(),
        };

        try {
            const inserted = await this.signalRepository.createBatch([signal]);
            return (Array.isArray(inserted) && inserted[0]) ? inserted[0] : signal;
        } catch (err) {
            if (FeedbackDeduplicationGuard.isUniqueViolation(err)) {
                throw FeedbackDeduplicationGuard.createConflictError();
            }
            throw err;
        }
    }
}

class DocsFeedbackStrategy extends IFeedbackChannelStrategy {
    /**
     * @param {object} [deps]
     * @param {object} [deps.docFeedbackService]
     */
    constructor(deps = {}) {
        super();
        this.docFeedbackService = deps.docFeedbackService || DocFeedbackService;
    }

    /**
     * Persiste el voto de documentación, invalida caché y retorna estadísticas SQL.
     * @param {{pagePath:string, rating:boolean}} payload
     * @param {{userId:string|null}} context
     * @returns {Promise<{submitted:boolean, stats:object}>}
     */
    async process(payload, context) {
        const pagePath = payload.pagePath || '/docs';
        return this.docFeedbackService.submitFeedback(pagePath, context?.userId || null, payload.rating);
    }
}

module.exports = {
    FEEDBACK_WEIGHT,
    IFeedbackChannelStrategy,
    RagUtilityFeedbackStrategy,
    DocsFeedbackStrategy,
};
