'use strict';

/**
 * @file llm/openai.js
 * @description Provider OpenAI para embeddings.
 *
 * Extraído de LLMHelper.js (Fase 5 — SRP).
 */

const { fetchWithRetry, toQuotaExceededError } = require('./shared');

/**
 * Genera un embedding para un texto usando OpenAI Embeddings API.
 *
 * @param {string} text
 * @param {object} [opts] - model, apiKey
 * @returns {Promise<number[]>} Vector de embedding
 */
const openaiEmbedding = async (text, opts = {}) => {
    const model = opts.model || 'text-embedding-3-small';
    const apiKey = opts.apiKey;

    if (!apiKey) {
        throw Object.assign(
            new Error('OpenAI Embedding: se requiere apiKey propia (BYOK) configurada en el nodo RAG.'),
            { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
        );
    }

    const response = await fetchWithRetry('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({ model, input: text }),
        signal: opts?.signal
    });

    if (!response.ok) {
        const errBody = await response.text();
        const quotaErr = toQuotaExceededError(errBody, 'openai', response.status);
        if (quotaErr) throw quotaErr;
        throw new Error(`OpenAI Embedding Error (${response.status}): ${errBody}`);
    }

    const data = await response.json();
    if (!data.data || !data.data[0] || !data.data[0].embedding) {
        throw new Error('OpenAI Embedding: formato de respuesta inválido');
    }

    return data.data[0].embedding;
};

module.exports = { openaiEmbedding };
