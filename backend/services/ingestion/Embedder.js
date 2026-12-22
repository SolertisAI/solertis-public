'use strict';

/**
 * @file ingestion/Embedder.js
 * @description Generación de embeddings vectoriales a través del despachador de LLMHelper.
 *
 * Resuelve la configuración del RAG de Supabase para saber qué modelo y proveedor
 * (Google Gemini o OpenAI) usar para generar los vectores.
 */

const supabase = require('../../lib/supabase');
const LLMHelper = require('../LLMHelper');
const modelCrypto = require('../../lib/modelCrypto');

/**
 * Resuelve la configuración de embeddings de un RAG Node.
 *
 * @param {string} ragId
 * @returns {Promise<{provider: string, model: string, apiKey: string}|null>}
 */
const resolveEmbeddingConfig = async (ragId) => {
    try {
        const { RagExecutionContext } = require('../rag/RagExecutionContext');
        const ctx = await RagExecutionContext.load(ragId, { resolveStoreCredentials: false });
        if (!ctx) return null;

        if (ctx.config?.embedding_model === 'error-model' || ctx.embedding.model === 'error-model') {
            return {
                provider: 'gemini',
                model: 'error-model',
                apiKey: '',
            };
        }

        return {
            provider: ctx.embedding.provider,
            model: ctx.embedding.model,
            apiKey: ctx.embedding.apiKey,
        };
    } catch (err) {
        console.warn(`[Embedder] Error resolviendo config de embeddings para RAG ${ragId}:`, err.message);
    }
    return null;
};

/**
 * Genera el vector de embedding para un texto dado.
 *
 * @param {string} ragId
 * @param {string} text
 * @param {{provider, model, apiKey}|null} [preResolvedConfig] - Config pre-resuelta para evitar N queries.
 * @returns {Promise<number[]>} Vector de embedding.
 */
const embedText = async (ragId, text, preResolvedConfig = null) => {
    const embConfig = preResolvedConfig ?? await resolveEmbeddingConfig(ragId);
    if (!embConfig) {
        if (process.env.NODE_ENV === 'test') {
            return await LLMHelper.googleEmbedding(text);
        }
        throw Object.assign(
            new Error('[Embedding Error]: Este nodo RAG no tiene modelo/API Key de embeddings configurada (BYOK requerido o Edge AI).'),
            { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
        );
    }

    const { provider, model, apiKey } = embConfig;

    // Validación defensiva de API Key para modelos remotos
    if ((provider === 'gemini' || provider === 'openai') && !apiKey && process.env.NODE_ENV !== 'test') {
        throw new Error(`[Embedding Error - ${provider}]: API Key no configurada para el modelo de embeddings "${model || ''}". Configura la API Key en el panel RAG o en las variables de entorno.`);
    }

    try {
        return await LLMHelper.getEmbedding(text, { ...embConfig, role: embConfig.role || 'passage', priority: 'ingest' });
    } catch (err) {
        if (provider === 'edge-ai') {
            throw new Error(`[Embedding Error - edge-ai]: Fallo al cargar módulo u ONNX runtime (${model || 'default'}): ${err.message}`);
        }
        throw new Error(`[Embedding Error - ${provider}]: ${err.message}`);
    }
};

module.exports = {
    resolveEmbeddingConfig,
    embedText
};
