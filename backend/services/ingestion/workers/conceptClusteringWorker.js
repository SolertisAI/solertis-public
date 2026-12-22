'use strict';
const { parentPort, workerData } = require('worker_threads');

/**
 * Worker de clustering de conceptos.
 * Recibe: { concepts: [{mid, name, embedding}], threshold: number }
 * Retorna: { mergeGroups: [[{mid, name}, ...]] } — cada grupo es [canonical, ...duplicados]
 */

const cosineSimilarity = (a, b) => {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] ** 2;
        normB += b[i] ** 2;
    }
    if (!normA || !normB) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
};

const { concepts, threshold } = workerData;
const merged = new Set();
const mergeGroups = [];

for (let i = 0; i < concepts.length; i++) {
    if (merged.has(i)) continue;
    const group = [i];
    for (let j = i + 1; j < concepts.length; j++) {
        if (merged.has(j)) continue;
        const sim = cosineSimilarity(concepts[i].embedding, concepts[j].embedding);
        if (sim >= threshold) {
            group.push(j);
            merged.add(j);
        }
    }
    if (group.length > 1) {
        mergeGroups.push(group.map(idx => ({ mid: concepts[idx].mid, name: concepts[idx].name })));
    }
}

parentPort.postMessage({ mergeGroups });
