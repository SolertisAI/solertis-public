'use strict';

/**
 * @file llm/gemini.js
 * @description Provider Google Gemini para chat/inferencia y embeddings.
 *
 * Extraído de LLMHelper.js (Fase 5 — SRP).
 */

const registry = require('../../config/modelRegistry');
const { fetchWithRetry, toQuotaExceededError } = require('./shared');

const GOOGLE_EMBEDDING_MODEL = process.env.GOOGLE_EMBEDDING_MODEL || registry.getDefaultEmbeddingModel('gemini') || 'gemini-embedding-001';
const GOOGLE_DEFAULT_CHAT_MODEL = (() => {
  const fromRegistry = registry.getDefaultModel('gemini');
  return fromRegistry || 'gemini-2.0-flash';
})();
const GOOGLE_BASE = process.env.GOOGLE_BASE || 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Llama a Gemini para generación de texto (chat/inferencia).
 *
 * @param {string} prompt
 * @param {object} [opts] - model, temperature, maxTokens, apiKey
 * @returns {Promise<string>}
 */
const geminiChat = async (prompt, opts = {}) => {
    if (process.env.NODE_ENV === 'test') {
        return `[Test Gemini response] ${prompt.slice(0, 50)}...`;
    }

    const model = opts.model || GOOGLE_DEFAULT_CHAT_MODEL;
    const temperature = opts.temperature ?? 0.3;
    const maxTokens = opts.maxTokens ?? 2048;
    const apiKey = opts.apiKey;
    if (!apiKey) {
        throw Object.assign(
            new Error('Gemini: No API key provided. Configure your provider API key (BYOK).'),
            { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
        );
    }

    const response = await fetchWithRetry(
        `${GOOGLE_BASE}/models/${model}:generateContent?key=${apiKey}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature,
                    maxOutputTokens: maxTokens
                }
            }),
            ...(opts.signal ? { signal: opts.signal } : {}),
        }
    );

    if (!response.ok) {
        const errBody = await response.text();
        const quotaErr = toQuotaExceededError(errBody, 'gemini', response.status);
        if (quotaErr) throw quotaErr;
        throw new Error(`Gemini API Error (${response.status}): ${errBody}`);
    }

    const data = await response.json();
    if (!data.candidates || !data.candidates[0]?.content?.parts?.[0]) {
        throw new Error('Gemini: formato de respuesta inválido');
    }

    return data.candidates[0].content.parts[0].text;
};

/**
 * Genera un embedding para un texto usando Google Gemini Embedding API.
 *
 * @param {string} text
 * @param {string|null} [customApiKey]
 * @param {string|null} [customModel]
 * @returns {Promise<number[]>} Vector de embedding
 */
const googleEmbedding = async (text, customApiKey = null, customModel = null, opts = {}) => {
    if (process.env.NODE_ENV === 'test' || (customApiKey && customApiKey.includes('dummy'))) {
        return Array(1536).fill(0.1);
    }

    const apiKey = customApiKey;
    if (!apiKey) {
        throw Object.assign(
            new Error('Google Embedding: No API key provided. Configure your embedding API key (BYOK).'),
            { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
        );
    }
    const model = customModel || GOOGLE_EMBEDDING_MODEL;

    const response = await fetchWithRetry(
        `${GOOGLE_BASE}/models/${model}:embedContent?key=${apiKey}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                content: { parts: [{ text }] }
            }),
            ...(opts?.signal ? { signal: opts.signal } : {}),
        }
    );

    if (!response.ok) {
        const errBody = await response.text();
        const quotaErr = toQuotaExceededError(errBody, 'gemini', response.status);
        if (quotaErr) throw quotaErr;

        let message;
        try {
            const parsed = JSON.parse(errBody);
            const errMsg = parsed?.error?.message || '';
            if (errMsg.includes('API key not valid') || errMsg.includes('API_KEY_INVALID')) {
                message = 'La API key de Google no es válida. Verifica que la key sea correcta y tenga habilitado el acceso a Generative AI API.';
            } else if (errMsg.includes('not enabled') || errMsg.includes('access')) {
                message = 'La API key de Google no tiene habilitado el acceso a la API de embeddings. Actívalo en Google Cloud Console.';
            } else if (errMsg) {
                message = `Error de API de Google: ${errMsg}`;
            }
        } catch {}
        throw new Error(message || `Error al conectar con API de Google (${response.status}). Verifica tu conexión de red e intenta de nuevo.`);
    }

    const data = await response.json();
    if (!data.embedding || !data.embedding.values) {
        throw new Error('Google Embedding: formato de respuesta inválido');
    }

    return data.embedding.values;
};

/**
 * Genera embeddings para múltiples textos en batch.
 *
 * @param {string[]} texts
 * @returns {Promise<number[][]>}
 */
const googleEmbeddingBatch = async (texts) => {
    return Promise.all(texts.map(t => googleEmbedding(t)));
};

module.exports = {
    geminiChat,
    googleEmbedding,
    googleEmbeddingBatch,
};
