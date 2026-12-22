'use strict';

/**
 * @file wilson.js
 * @description Intervalo de confianza Wilson (95%) para conteos 👍/👎.
 * Espejo backend de frontend/src/lib/stats/wilson.ts (mantener sincronizados).
 */

/**
 * @param {number} likes
 * @param {number} dislikes
 * @param {number} [z=1.96]
 * @returns {{n:number, point:number, low:number, high:number}|null}
 */
function wilsonInterval(likes, dislikes, z = 1.96) {
    const n = likes + dislikes;
    if (n === 0) return null;
    const p = likes / n;
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const centre = (p + z2 / (2 * n)) / denom;
    const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
    return { n, point: p, low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

/**
 * Límite inferior de Wilson (para ranking honesto de muestras pequeñas).
 * @param {number} likes
 * @param {number} dislikes
 * @param {number} [z=1.96]
 * @returns {number}
 */
function wilsonLowerBound(likes, dislikes, z = 1.96) {
    const interval = wilsonInterval(likes, dislikes, z);
    return interval ? interval.low : 0;
}

module.exports = { wilsonInterval, wilsonLowerBound };
