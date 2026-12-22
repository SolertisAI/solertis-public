'use strict';

/**
 * @file McpScoringStrategies.js
 * @description Estrategias GoF (Strategy) para el cálculo de veredicto, histéresis
 *   y límite inferior Wilson 95% de los votos implícitos/híbridos de nodos MCP (CU15).
 *
 * Referencias:
 *   - Refactor CU15.md §3 y §4 (`IVoteScoringStrategy`, `ImplicitUsageScoringStrategy`,
 *     `HybridExplicitScoringStrategy`).
 */

const { wilsonLowerBound } = require('../../lib/wilson');

/**
 * Interfaz base (Strategy) para algoritmos de scoring y histéresis de votos MCP.
 */
class IVoteScoringStrategy {
    constructor(name = 'base') {
        this.strategyName = name;
    }

    /**
     * Evalúa el veredicto de la ventana actual a partir de estadísticas de uso.
     * @param {{total:number, success:number, fail:number, empty:number, explicitScore?:number, judgeVerdict?:string}} _usageStats
     * @param {object} [_config]
     * @returns {'like'|'dislike'|null}
     */
    evaluateVerdict(_usageStats, _config) {
        throw new Error('IVoteScoringStrategy.evaluateVerdict() debe implementarse en la subclase.');
    }

    /**
     * Determina si el voto persistido debe voltear considerando la histéresis.
     * @param {'like'|'dislike'} _currentVerdict
     * @param {object|string|null} _existingVote
     * @param {string|object} [_windowKeyOrHistory]
     * @param {number} [_hysteresis]
     * @returns {boolean}
     */
    shouldFlip(_currentVerdict, _existingVote, _windowKeyOrHistory, _hysteresis) {
        throw new Error('IVoteScoringStrategy.shouldFlip() debe implementarse en la subclase.');
    }

    /**
     * Calcula el límite inferior del intervalo de confianza Wilson (95%).
     * @param {number} likes
     * @param {number} dislikes
     * @returns {number}
     */
    computeWilsonLower(likes, dislikes) {
        return wilsonLowerBound(likes, dislikes);
    }
}

/**
 * Estrategia por defecto: scoring estrictamente implícito basado en señales S9–S11
 * derivadas de `mcp_usage_log` (umbral neutral <3 usos, histéresis ≥2 ventanas).
 */
class ImplicitScoringStrategy extends IVoteScoringStrategy {
    constructor() {
        super('implicit_usage_v1');
    }

    /**
     * @param {{total:number, success:number, fail:number, empty:number}} usageStats
     * @param {object|number} [config] - Objeto config ({ utilityNeutralUses }) o número neutralUses
     * @returns {'like'|'dislike'|null}
     */
    evaluateVerdict(usageStats, config = {}) {
        const neutralUses = typeof config === 'number'
            ? config
            : (config?.utilityNeutralUses ?? 3);

        const total = usageStats?.total || 0;
        if (total < neutralUses) return null;

        const success = usageStats?.success || 0;
        const fail = usageStats?.fail || 0;
        const empty = usageStats?.empty || 0;

        if (success > 0 && success >= fail && empty === 0) return 'like';
        if (fail >= total - empty && fail > 0) return 'dislike';
        if (fail > success) return 'dislike';
        if (empty >= total && total > 0) return 'dislike';
        return null; // ambiguo -> mantener voto existente o delegar a estrategia híbrida
    }

    /**
     * Histéresis: exige ≥N ventanas consecutivas en sentido contrario para voltear.
     * Soporta tanto firma de objeto `(currentVerdict, existingVoteObj, windowKey, hysteresis)`
     * como firma legacy `(currentVerdict, existingVerdictStr, windowHistoryObj, hysteresis)`.
     *
     * @param {'like'|'dislike'} currentVerdict
     * @param {{verdict?:string, windows?:object}|string|null} existingVote
     * @param {string|object|null} [windowKeyOrHistory]
     * @param {number} [hysteresis=2]
     * @returns {boolean}
     */
    shouldFlip(currentVerdict, existingVote, windowKeyOrHistory = null, hysteresis = 2) {
        const existingVerdict = typeof existingVote === 'string'
            ? existingVote
            : (existingVote?.verdict || null);

        if (!existingVerdict) return true; // primer voto
        if (currentVerdict === existingVerdict) return false;

        let priorWindows;
        if (typeof windowKeyOrHistory === 'object' && windowKeyOrHistory !== null) {
            priorWindows = { ...windowKeyOrHistory };
        } else {
            priorWindows = { ...(existingVote?.windows || {}) };
            if (typeof windowKeyOrHistory === 'string' && windowKeyOrHistory) {
                delete priorWindows[windowKeyOrHistory];
            }
        }

        const keys = Object.keys(priorWindows).sort();
        let consecutive = 0;
        for (let i = keys.length - 1; i >= 0; i--) {
            if (priorWindows[keys[i]]?.verdict === currentVerdict) {
                consecutive++;
            } else {
                break;
            }
        }
        return consecutive + 1 >= hysteresis;
    }
}

/**
 * Estrategia híbrida: combina señales implícitas S9–S11 con señal explícita/juez
 * cuando la heurística implícita resulta ambigua.
 */
class HybridScoringStrategy extends ImplicitScoringStrategy {
    constructor() {
        super();
        this.strategyName = 'hybrid_explicit_v1';
    }

    /**
     * @param {{total:number, success:number, fail:number, empty:number, explicitScore?:number, judgeVerdict?:string}} usageStats
     * @param {object|number} [config]
     * @returns {'like'|'dislike'|null}
     */
    evaluateVerdict(usageStats, config = {}) {
        const neutralUses = typeof config === 'number'
            ? config
            : (config?.utilityNeutralUses ?? 3);

        const total = usageStats?.total || 0;
        if (total < neutralUses) return null;

        const implicit = super.evaluateVerdict(usageStats, config);
        if (implicit) return implicit;

        if (usageStats?.judgeVerdict === 'like' || usageStats?.judgeVerdict === 'dislike') {
            return usageStats.judgeVerdict;
        }

        if (typeof usageStats?.explicitScore === 'number' && Number.isFinite(usageStats.explicitScore)) {
            const successRate = total > 0 ? (usageStats.success || 0) / total : 0;
            const combined = (0.6 * successRate) + (0.4 * usageStats.explicitScore);
            if (combined >= 0.6) return 'like';
            if (combined <= 0.4) return 'dislike';
        }

        return null;
    }
}

module.exports = {
    IVoteScoringStrategy,
    ImplicitScoringStrategy,
    HybridScoringStrategy,
    // Alias alineados con los nombres en Refactor CU15.md
    ImplicitUsageScoringStrategy: ImplicitScoringStrategy,
    HybridExplicitScoringStrategy: HybridScoringStrategy,
};
