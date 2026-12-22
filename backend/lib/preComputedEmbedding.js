'use strict';

/**
 * @file preComputedEmbedding.js
 * @description Validación y re-normalización de embeddings pre-computados enviados
 *   por el cliente (Fase 3). Solo se aceptan cuando `embSpec.isLocal === true`
 *   (Edge AI), con longitud exacta 384, valores finitos y norma L2 > 0.
 */

const EXPECTED_DIMENSION = 384;

/**
 * Valida y re-normaliza (L2) un `preComputedEmbedding` del cliente.
 *
 * @param {*} embedding - Valor recibido (debe ser array).
 * @param {object} embSpec - Spec resuelto por `resolveEmbeddingSpec`.
 * @returns {number[]} Vector normalizado (norma L2 = 1).
 * @throws {Error} con `code` y `statusCode` si la validación falla.
 */
function validateAndNormalizePreComputedEmbedding(embedding, embSpec) {
    if (!embSpec || embSpec.isLocal !== true) {
        throw Object.assign(
            new Error('preComputedEmbedding solo está permitido para embeddings locales (Edge AI).'),
            { statusCode: 400, code: 'PRECOMPUTED_EMBEDDING_NOT_ALLOWED' }
        );
    }

    if (!Array.isArray(embedding) || embedding.length !== EXPECTED_DIMENSION) {
        throw Object.assign(
            new Error(`preComputedEmbedding debe ser un vector de ${EXPECTED_DIMENSION} dimensiones.`),
            { statusCode: 400, code: 'PRECOMPUTED_EMBEDDING_INVALID_DIMENSION' }
        );
    }

    if (!embedding.every((x) => typeof x === 'number' && Number.isFinite(x))) {
        throw Object.assign(
            new Error('preComputedEmbedding contiene valores no finitos o no numéricos.'),
            { statusCode: 400, code: 'PRECOMPUTED_EMBEDDING_INVALID_VALUES' }
        );
    }
    const vec = embedding;

    let normSq = 0;
    for (const x of vec) normSq += x * x;
    const norm = Math.sqrt(normSq);
    if (!Number.isFinite(norm) || norm <= 0) {
        throw Object.assign(
            new Error('preComputedEmbedding tiene norma L2 inválida (0).'),
            { statusCode: 400, code: 'PRECOMPUTED_EMBEDDING_ZERO_NORM' }
        );
    }

    return vec.map((x) => x / norm);
}

module.exports = { validateAndNormalizePreComputedEmbedding, EXPECTED_DIMENSION };
