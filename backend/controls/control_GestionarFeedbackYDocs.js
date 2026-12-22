'use strict';

/**
 * @file control_GestionarFeedbackYDocs.js
 * @description Controlador BCE de Fabricación Pura (CU16 — Gestionar Feedback y Docs)
 *   estructurado como Fachada (GoF Facade). Orquesta:
 *   - Chain of Responsibility (`RagVisibilityGuard` → `FeedbackDeduplicationGuard`)
 *   - Strategy (`RagUtilityFeedbackStrategy`, `DocsFeedbackStrategy`)
 *   - Observer (`UtilityEvidenceBridge` → `UtilityLedgerService.accumulateEvidence`)
 */

const {
    createRagFeedbackGuardChain,
    FeedbackDeduplicationGuard,
} = require('../services/feedback/FeedbackGuardChain');
const {
    RagUtilityFeedbackStrategy,
    DocsFeedbackStrategy,
} = require('../services/feedback/FeedbackStrategies');
const { UtilityEvidenceBridge } = require('../services/feedback/UtilityEvidenceBridge');
const DocFeedbackService = require('../services/DocFeedbackService');

class ControlGestionarFeedbackYDocs {
    /**
     * @param {object} [deps] - Inyección de dependencias para testing
     */
    constructor(deps = {}) {
        this.ragGuardChain = deps.ragGuardChain || createRagFeedbackGuardChain(deps);
        this.docsGuardChain = deps.docsGuardChain || new FeedbackDeduplicationGuard(deps);
        this.docFeedbackService = deps.docFeedbackService || DocFeedbackService;

        const ragStrategy = deps.ragStrategy || new RagUtilityFeedbackStrategy(deps);
        const docsStrategy = deps.docsStrategy || new DocsFeedbackStrategy(deps);

        /** @type {Map<string, import('../services/feedback/FeedbackStrategies').IFeedbackChannelStrategy>} */
        this.channelStrategies = new Map([
            ['rag', ragStrategy],
            ['docs', docsStrategy],
        ]);

        /** @type {Array<import('../services/feedback/UtilityEvidenceBridge').IFeedbackObserver>} */
        this.observers = deps.observers || [new UtilityEvidenceBridge(deps)];
    }

    /**
     * Registra feedback explícito (chat capa 4) o autoreporte (capa 3) sobre un nodo RAG.
     *
     * @param {string} ragId
     * @param {string} userId
     * @param {{itemId:string, polarity:'positive'|'negative', itemType?:string, signalKey?:string, weight?:number}} payload
     * @returns {Promise<object>} Señal creada
     */
    async registrarFeedbackRag(ragId, userId, payload) {
        const context = {
            channel: 'rag',
            ragId,
            userId,
            itemId: payload.itemId,
            signalKey: payload.signalKey || 'S5',
        };

        await this.ragGuardChain.validate(context);

        const strategy = this.channelStrategies.get('rag');
        const createdSignal = await strategy.process(payload, context);

        await this.notificarObservadores(createdSignal);
        return createdSignal;
    }

    /**
     * Registra feedback sobre una página de documentación e invalida caché de stats.
     *
     * @param {string} pagePath
     * @param {string|null} userId
     * @param {boolean} rating
     * @returns {Promise<{submitted:boolean, stats:object}>}
     */
    async registrarFeedbackDocs(pagePath, userId, rating) {
        const normalizedPath = pagePath || '/docs';
        const context = {
            channel: 'docs',
            pagePath: normalizedPath,
            userId: userId || null,
        };

        await this.docsGuardChain.validate(context);

        const strategy = this.channelStrategies.get('docs');
        return strategy.process({ pagePath: normalizedPath, rating }, context);
    }

    /**
     * Obtiene estadísticas agregadas de documentación (cacheadas en `RedisCache` + RPC SQL).
     *
     * @param {string} [pagePath]
     * @returns {Promise<object>}
     */
    async obtenerEstadisticasDocs(pagePath) {
        if (pagePath) {
            return this.docFeedbackService.getPageStats(pagePath);
        }
        return this.docFeedbackService.getAllStats();
    }

    /**
     * Notifica a todos los observadores registrados (`UtilityEvidenceBridge`).
     * @param {object} signal
     */
    async notificarObservadores(signal) {
        for (const observer of this.observers) {
            await observer.onUtilityFeedbackAccepted(signal);
        }
    }
}

const controlGestionarFeedbackYDocs = new ControlGestionarFeedbackYDocs();

module.exports = controlGestionarFeedbackYDocs;
module.exports.ControlGestionarFeedbackYDocs = ControlGestionarFeedbackYDocs;
