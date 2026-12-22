'use strict';

/**
 * @file PruningStrategies.js
 * @description Patrón Strategy (`IPruningStrategy`) para identificar nodos candidatos a poda (CU05).
 *
 * Estrategias concretas:
 *  - `LowUtilityPruningStrategy` (alias `ZeroHitPruningStrategy`): selecciona chunks con
 *    tasa de aciertos `<= minHitRate` (por defecto 0).
 *  - `OrphanRedundantPruningStrategy` (alias `OrphanNodePruningStrategy`): combina chunks
 *    huérfanos / redundantes detectados por el grafo con baja utilidad.
 */

class IPruningStrategy {
    constructor(name) {
        this.name = name || 'base_pruning_strategy';
    }

    /**
     * Identifica los IDs de chunks candidatos a ser podados.
     * @param {string[]} allChunkIds
     * @param {Record<string, number>} usageTracker
     * @param {object} [opts]
     * @returns {string[]}
     */
    identifyCandidates(/* allChunkIds, usageTracker, opts */) {
        throw new Error('IPruningStrategy.identifyCandidates() debe ser implementado.');
    }
}

/**
 * Selecciona nodos cuya cantidad de recuperaciones en el benchmark es <= minHitRate (default 0).
 */
class LowUtilityPruningStrategy extends IPruningStrategy {
    constructor(minHitRate = 0) {
        super('ragas_low_utility_v1');
        this.minHitRate = minHitRate;
    }

    identifyCandidates(allChunkIds = [], usageTracker = {}, opts = {}) {
        const threshold = opts.minHitRate ?? this.minHitRate;
        const tracker = usageTracker || {};
        return (allChunkIds || []).filter((chunkId) => (Number(tracker[chunkId]) || 0) <= threshold);
    }
}

/**
 * Selecciona nodos huérfanos o marcados como redundantes que además no superan el umbral de uso.
 */
class OrphanRedundantPruningStrategy extends IPruningStrategy {
    constructor(minHitRate = 0) {
        super('orphan_redundant_v1');
        this.minHitRate = minHitRate;
    }

    identifyCandidates(allChunkIds = [], usageTracker = {}, opts = {}) {
        const threshold = opts.minHitRate ?? this.minHitRate;
        const tracker = usageTracker || {};
        const orphanSet = new Set(Array.isArray(opts.orphanChunkIds) ? opts.orphanChunkIds : []);
        const redundantSet = new Set(Array.isArray(opts.redundantChunkIds) ? opts.redundantChunkIds : []);

        const candidates = new Set();
        for (const chunkId of allChunkIds || []) {
            const hits = Number(tracker[chunkId]) || 0;
            const isOrphanOrRedundant = orphanSet.has(chunkId) || redundantSet.has(chunkId);
            if (isOrphanOrRedundant && hits <= threshold) {
                candidates.add(chunkId);
            } else if (orphanSet.size === 0 && redundantSet.size === 0 && hits <= threshold) {
                // Fallback seguro cuando no se suministra metadata estructural de huérfanos
                candidates.add(chunkId);
            }
        }
        return Array.from(candidates);
    }
}

module.exports = {
    IPruningStrategy,
    LowUtilityPruningStrategy,
    ZeroHitPruningStrategy: LowUtilityPruningStrategy,
    OrphanRedundantPruningStrategy,
    OrphanNodePruningStrategy: OrphanRedundantPruningStrategy,
};
