'use strict';

/**
 * @file ingestion/Chunker.js
 * @description Segmentación de texto (chunking) con solapamiento (overlap).
 */

const DEFAULT_CHUNK_SIZE = 400;
const DEFAULT_CHUNK_OVERLAP = 50;

/**
 * Divide un texto en bloques (chunks) de tamaño fijo con un solapamiento definido.
 *
 * @param {string} text - Contenido de texto a dividir.
 * @param {number} [size=400] - Tamaño máximo de cada bloque.
 * @param {number} [overlap=50] - Solapamiento de caracteres entre bloques consecutivos.
 * @returns {string[]} Lista de chunks.
 */
const chunkText = (text, size = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_CHUNK_OVERLAP) => {
    if (!text) return [];
    // GUARD: prevenir loop infinito
    if (typeof size !== 'number' || size <= 0) throw new Error(`[Chunker] chunkSize debe ser un número positivo. Recibido: ${size}`);
    if (typeof overlap !== 'number' || overlap < 0) throw new Error(`[Chunker] chunkOverlap debe ser >= 0. Recibido: ${overlap}`);
    if (overlap >= size) throw new Error(`[Chunker] chunkOverlap (${overlap}) debe ser menor que chunkSize (${size}) para evitar un loop infinito.`);
    const chunks = [];
    let i = 0;
    while (i < text.length) {
        chunks.push(text.slice(i, i + size));
        i += size - overlap;
    }
    return chunks;
};

module.exports = {
    chunkText,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_CHUNK_OVERLAP
};
