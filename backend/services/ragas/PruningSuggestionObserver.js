'use strict';

/**
 * @file PruningSuggestionObserver.js
 * @description Patrón Observer (`IEvaluationObserver`) que desacopla la evaluación RAGAS
 * del análisis dry-run de sugerencias de poda (CU05).
 */

const logger = require('../../lib/logger');

class IEvaluationObserver {
    async onEvaluationCompleted(/* ragId, usageTracker, metrics, meta */) {
        throw new Error('IEvaluationObserver.onEvaluationCompleted() debe ser implementado.');
    }
}

class PruningSuggestionObserver extends IEvaluationObserver {
    /**
     * @param {object} [deps]
     * @param {object} [deps.graphPruningService]
     * @param {Function} [deps.enqueueJob]
     */
    constructor(deps = {}) {
        super();
        this.graphPruningService = deps.graphPruningService || null;
        this.enqueueJob = typeof deps.enqueueJob === 'function' ? deps.enqueueJob : null;
    }

    _getPruningService() {
        return this.graphPruningService || require('../GraphPruningService');
    }

    /**
     * Reacciona al cierre de una evaluación RAGAS ejecutando detección dry-run
     * y persistiendo sugerencias en `graph_pruning_commands` (o encolando `prune-after-eval`
     * cuando corre en modo worker asíncrono para no bloquear `LOCK_TTL_MS`).
     */
    async onEvaluationCompleted(ragId, usageTracker = {}, metrics = {}, meta = {}) {
        if (meta?.skipPruningObserver) {
            return { skipped: true };
        }
        if (!usageTracker || Object.keys(usageTracker).length === 0) {
            logger.info(
                { ragId, evaluationResultId: meta?.evaluationResultId || null },
                '[PruningSuggestionObserver] Omitiendo sugerencia de poda: usageTracker vacío (0 chunks recuperados)'
            );
            return { skipped: true, reason: 'empty_usage_tracker' };
        }
        if (this.enqueueJob) {
            try {
                await this.enqueueJob('prune-after-eval', {
                    ragId,
                    usageTracker,
                    evaluationResultId: meta?.evaluationResultId || null,
                });
                return { queued: true };
            } catch (enqueueErr) {
                logger.warn(
                    { err: enqueueErr.message, ragId },
                    '[PruningSuggestionObserver] No se pudo encolar prune-after-eval (no crítico)'
                );
                return { error: enqueueErr.message };
            }
        }
        const pruningSvc = this._getPruningService();
        try {
            return await pruningSvc.analyzeAndSuggestPruning(ragId, usageTracker, {
                evaluationResultId: meta?.evaluationResultId || null,
                dryRun: true,
            });
        } catch (err) {
            logger.warn(
                { err: err.message, ragId },
                '[PruningSuggestionObserver] Falló el análisis de sugerencias de poda post-evaluación'
            );
            return { error: err.message };
        }
    }
}

module.exports = {
    IEvaluationObserver,
    PruningSuggestionObserver,
};
