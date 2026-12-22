'use strict';

/**
 * @file StandardRagasEvaluator.js
 * @description Implementación de Template Method + Strategy + Observer para evaluación RAGAS (CU05).
 *
 * Patrones GoF aplicados:
 *  - Template Method: `AbstractRagasEvaluator.evaluateAndPersist()` define el ciclo invariable
 *    (recuperar contexto -> generar respuesta -> ejecutar estrategias de métricas -> calcular ΔQ
 *     -> persistir resultados -> notificar observadores).
 *  - Strategy: `IRagasMetricStrategy` implementado por `FaithfulnessMetricStrategy`,
 *    `AnswerRelevancyMetricStrategy`, `ContextPrecisionMetricStrategy` y `ContextRecallMetricStrategy`.
 *  - Observer: `IEvaluationObserver` notificado vía `notifyEvaluationCompleted()`.
 */

const {
    FAITHFULNESS_PROMPT,
    ANSWER_RELEVANCE_PROMPT,
    CONTEXT_PRECISION_PROMPT,
    CONTEXT_RECALL_PROMPT,
} = require('../../lib/ragasPrompts');
const LLMHelper = require('../LLMHelper');
const { extractScore } = require('../../utils/llmParser');
const logger = require('../../lib/logger');

// ── Strategy: IRagasMetricStrategy ──────────────────────────────────────────

class IRagasMetricStrategy {
    constructor(metricKey, promptTemplate) {
        this.metricKey = metricKey;
        this.promptTemplate = promptTemplate;
    }

    /**
     * Evalúa una métrica RAGAS individual (0.0 - 1.0).
     * @param {object} vars - { question, generatedAnswer, contexts, groundTruth }
     * @param {object} [llmApi] - { evaluateMetric?, judgeProvider, judgeKey, judgeTemperature }
     * @returns {Promise<number>}
     */
    async computeScore(vars, llmApi = {}) {
        if (typeof llmApi.evaluateMetric === 'function') {
            return llmApi.evaluateMetric(this.promptTemplate, vars, llmApi);
        }

        const contextText = Array.isArray(vars.contexts)
            ? vars.contexts.join('\n---\n')
            : vars.contexts || '';

        const filled = this.promptTemplate
            .replace(/\{\{GROUND_TRUTH\}\}/g, vars.groundTruth || '')
            .replace(/\{\{QUESTION\}\}/g, vars.question || '');

        const userMessage = [
            vars.question ? `Pregunta: ${vars.question}\n` : '',
            contextText ? `Contexto:\n${contextText}\n` : '',
            vars.generatedAnswer ? `Respuesta Generada:\n${vars.generatedAnswer}\n` : '',
            vars.groundTruth ? `\nVerdad de Referencia: ${vars.groundTruth}` : '',
        ].filter(Boolean).join('\n');

        const result = await LLMHelper.deepseekChat(filled, userMessage, {
            temperature: llmApi.judgeTemperature ?? 0.1,
            maxTokens: 400,
            provider: llmApi.judgeProvider,
            apiKey: llmApi.judgeKey,
        });

        return extractScore(result);
    }
}

class FaithfulnessMetricStrategy extends IRagasMetricStrategy {
    constructor() {
        super('faithfulness', FAITHFULNESS_PROMPT);
    }
}

class AnswerRelevancyMetricStrategy extends IRagasMetricStrategy {
    constructor() {
        super('answerRelevance', ANSWER_RELEVANCE_PROMPT);
    }
}

class ContextPrecisionMetricStrategy extends IRagasMetricStrategy {
    constructor() {
        super('contextPrecision', CONTEXT_PRECISION_PROMPT);
    }
}

class ContextRecallMetricStrategy extends IRagasMetricStrategy {
    constructor() {
        super('contextRecall', CONTEXT_RECALL_PROMPT);
    }
}

// ── Template Method: AbstractRagasEvaluator ─────────────────────────────────

class AbstractRagasEvaluator {
    /**
     * @param {object} [deps]
     * @param {IRagasMetricStrategy[]} [deps.metricStrategies]
     * @param {object[]} [deps.observers]
     * @param {string} [deps.strategyProfile]
     */
    constructor(deps = {}) {
        this.metricStrategies = deps.metricStrategies || [
            new FaithfulnessMetricStrategy(),
            new AnswerRelevancyMetricStrategy(),
            new ContextPrecisionMetricStrategy(),
            new ContextRecallMetricStrategy(),
        ];
        this.observers = Array.isArray(deps.observers) ? [...deps.observers] : [];
        this.strategyProfile = deps.strategyProfile || 'standard_ragas_v1';
    }

    /**
     * Suscribe un observador `IEvaluationObserver`.
     * @param {{ onEvaluationCompleted: Function }} observer
     */
    attachObserver(observer) {
        if (observer && typeof observer.onEvaluationCompleted === 'function') {
            if (!this.observers.includes(observer)) {
                this.observers.push(observer);
            }
        }
        return this;
    }

    /**
     * Desuscribe un observador.
     * @param {object} observer
     */
    detachObserver(observer) {
        this.observers = this.observers.filter((o) => o !== observer);
        return this;
    }

    /**
     * Notifica a todos los observadores suscritos al finalizar la evaluación.
     * Los errores en observadores se capturan y loguean para no romper el flujo principal.
     */
    async notifyEvaluationCompleted(ragId, usageTracker, metrics, meta = {}) {
        const results = [];
        for (const observer of this.observers) {
            try {
                const res = await observer.onEvaluationCompleted(ragId, usageTracker, metrics, meta);
                results.push({ observer: observer.constructor?.name || 'observer', ok: true, result: res });
            } catch (err) {
                logger.warn(
                    { err: err.message, ragId, observer: observer.constructor?.name },
                    '[RagasEvaluator] Error en observador post-evaluación (no crítico)'
                );
                results.push({ observer: observer.constructor?.name || 'observer', ok: false, error: err.message });
            }
        }
        return results;
    }

    /**
     * Ejecuta las estrategias de métricas configuradas sobre un caso de prueba.
     * @param {object} evalVars - { question, generatedAnswer, contexts, groundTruth }
     * @param {object} llmApi - { judgeProvider, judgeKey, judgeTemperature, evaluateMetric? }
     * @returns {Promise<Record<string, number>>}
     */
    async runMetricStrategies(evalVars, llmApi = {}) {
        const entries = await Promise.all(
            this.metricStrategies.map(async (strategy) => {
                const score = await strategy.computeScore(evalVars, llmApi);
                return [strategy.metricKey, score];
            })
        );
        return Object.fromEntries(entries);
    }

    /**
     * Calcula el Semantic Lift (ΔQ) entre las métricas actuales y las previas.
     * @param {object} currentMetrics
     * @param {object|null} previousMetrics
     * @returns {number|null}
     */
    computeSemanticLift(currentMetrics, previousMetrics) {
        if (!previousMetrics) return null;
        const deltaF = (currentMetrics.faithfulness || 0) - (previousMetrics.faithfulness || 0);
        const deltaAR = (currentMetrics.answerRelevance || 0) - (previousMetrics.answerRelevance || 0);
        const deltaCP = (currentMetrics.contextPrecision || 0) - (previousMetrics.contextPrecision || 0);
        const deltaCR = (currentMetrics.contextRecall || 0) - (previousMetrics.contextRecall || 0);
        return Math.round((deltaF + deltaAR + deltaCP + deltaCR) * 1000) / 1000;
    }

    /**
     * Hook abstracto para recuperar contexto y evaluar casos.
     */
    async evaluateNode(/* ragId, neo4jConfig, opts, benchmark */) {
        throw new Error('AbstractRagasEvaluator.evaluateNode() debe ser implementado por una subclase.');
    }

    /**
     * Hook abstracto para persistir resultados.
     */
    async persistResults(/* ragId, evalResult, opts */) {
        throw new Error('AbstractRagasEvaluator.persistResults() debe ser implementado por una subclase.');
    }

    /**
     * Template Method: ejecuta evaluación -> persistencia -> notificación a observadores.
     */
    async evaluateAndPersist(ragId, neo4jConfig, opts = {}, benchmark = null) {
        const evalResult = await this.evaluateNode(ragId, neo4jConfig, opts, benchmark);
        const { evaluationResultId } = await this.persistResults(ragId, evalResult, {
            ...opts,
            strategyProfile: opts.strategyProfile || this.strategyProfile,
        });

        const observerResults = await this.notifyEvaluationCompleted(
            ragId,
            evalResult.usageTracker || {},
            evalResult.metrics,
            {
                evaluationResultId,
                deltaQ: evalResult.deltaQ,
                strategyProfile: opts.strategyProfile || this.strategyProfile,
                skipPruningObserver: opts.skipPruningObserver === true,
            }
        );

        return {
            metrics: evalResult.metrics,
            deltaQ: evalResult.deltaQ,
            details: evalResult.details,
            previousMetrics: evalResult.previousMetrics,
            usageTracker: evalResult.usageTracker,
            evaluatedAt: evalResult.evaluatedAt,
            evaluationResultId,
            observerResults,
        };
    }
}

// ── Concrete Evaluator: StandardRagasEvaluator ──────────────────────────────

class StandardRagasEvaluator extends AbstractRagasEvaluator {
    constructor(deps = {}) {
        super(deps);
        this.ragasService = deps.ragasService || null;
    }

    _getRagasService() {
        return this.ragasService || require('../RagasEvaluationService');
    }

    async prepareEvaluation(ragId, evaluationModelId) {
        return this._getRagasService().prepareEvaluation(ragId, evaluationModelId);
    }

    async evaluateNode(ragId, neo4jConfig, opts = {}, benchmark = null) {
        const svc = this._getRagasService();
        return svc.evaluateNode(ragId, neo4jConfig, {
            ...opts,
            metricStrategies: this.metricStrategies,
            evaluator: this,
        }, benchmark);
    }

    async persistResults(ragId, evalResult, opts = {}) {
        const svc = this._getRagasService();
        await svc.persistMetrics(ragId, evalResult);

        let evaluationResultId = null;
        if (opts.evaluationModelId) {
            evaluationResultId = await svc.persistModelMetrics(ragId, opts.evaluationModelId, evalResult, opts);
        }
        return { evaluationResultId };
    }
}

module.exports = {
    IRagasMetricStrategy,
    FaithfulnessMetricStrategy,
    AnswerRelevancyMetricStrategy,
    AnswerRelevanceMetricStrategy: AnswerRelevancyMetricStrategy,
    ContextPrecisionMetricStrategy,
    ContextRecallMetricStrategy,
    AbstractRagasEvaluator,
    StandardRagasEvaluator,
};
