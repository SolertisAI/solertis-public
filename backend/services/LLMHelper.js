'use strict';

/**
 * @file LLMHelper.js
 * @description Fachada delgada (Thin Facade) para acceso a LLMs y embeddings.
 *
 * ⚠️  NOTA ARQUITECTÓNICA (Fase 5 — Decomposición de Monolitos):
 * Este archivo se ha descompuesto en proveedores especializados bajo `llm/`:
 *   - llm/shared.js   → Utilidades de red y cuota compartidas.
 *   - llm/deepseek.js → Proveedor de DeepSeek y compatible con OpenAI Chat.
 *   - llm/gemini.js   → Proveedor de Google Gemini (Chat & Embeddings).
 *   - llm/claude.js   → Proveedor de Anthropic Claude (Messages & Tools).
 *   - llm/openai.js   → Proveedor de OpenAI (Embeddings).
 *
 * Mantiene compatibilidad total con el resto de la aplicación y expone los
 * mismos métodos y helpers de reintento/fallbacks.
 */

const { deepseekChat, deepseekChatWithTools, deepseekChatStream, CHAT_DISPATCH, TOOLS_DISPATCH } = require('./llm/deepseek');
const { geminiChat, googleEmbedding, googleEmbeddingBatch } = require('./llm/gemini');
const { claudeChatWithTools } = require('./llm/claude');
const { openaiEmbedding } = require('./llm/openai');
const {
    acquireEdgePipeline,
    releaseEdgePipelines,
    formatEdgeEmbeddingInput,
    generateEdgeEmbedding,
} = require('./llm/edgeOnnxEngine');

// Registros internos para despacho de proveedores (OCP)
const EMBEDDING_DISPATCH = {};

/**
 * Intenta parsear texto a JSON de forma segura reparando truncamientos comunes.
 *
 * @param {string} text
 * @returns {object} Objeto JSON parseado.
 */
const safeJsonParse = (text) => {
    try {
        return JSON.parse(text);
    } catch (err) {
        let fixed = text.trim();
        const stack = [];
        let inString = false;
        let escaped = false;

        for (const ch of fixed) {
            if (escaped) { escaped = false; continue; }
            if (ch === '\\' && inString) { escaped = true; continue; }
            if (ch === '"' && !escaped) { inString = !inString; continue; }
            if (inString) continue;
            if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
            if (ch === '}' || ch === ']') {
                if (stack.length > 0 && stack[stack.length - 1] === ch) stack.pop();
            }
        }

        while (stack.length > 0) {
            const closer = stack.pop();
            if (closer === '}') fixed += '}';
            else if (closer === ']') fixed += ']';
        }

        fixed = fixed.replace(/,(\s*[}\]])/g, '$1');

        try {
            return JSON.parse(fixed);
        } catch {
            const arrMatch = fixed.match(/\[[\s\S]*?\]/);
            if (arrMatch) return JSON.parse(arrMatch[0]);
            const objMatch = fixed.match(/\{[\s\S]*\}/);
            if (objMatch) return JSON.parse(objMatch[0]);
            throw err;
        }
    }
};

/**
 * Invocación a un LLM con respuesta JSON garantizada, multi-provider (M5b).
 *
 * - `deepseek` / `openai` / `openai-compat`: modo JSON nativo (`response_format: json_object`).
 * - `claude` / `gemini`: sin modo JSON nativo → se refuerza la instrucción de devolver JSON
 *   estricto y se parsea de forma tolerante (fences markdown + `safeJsonParse`).
 *
 * @param {string} systemPrompt
 * @param {string} userMessage
 * @param {object} [opts]
 * @returns {Promise<object>}
 */
const deepseekJson = async (systemPrompt, userMessage, opts = {}) => {
    const provider = String(opts.provider || 'deepseek').toLowerCase();
    const nativeJson = provider === 'deepseek' || provider === 'openai' || provider === 'openai-compat';

    // Providers sin modo JSON nativo necesitan una instrucción explícita de JSON estricto.
    const system = nativeJson
        ? systemPrompt
        : `${systemPrompt}\n\nIMPORTANTE: responde ÚNICAMENTE con un objeto JSON válido, sin bloques de código markdown ni texto adicional.`;

    const text = await deepseekChat(system, userMessage, {
        ...opts,
        responseFormat: nativeJson ? 'json' : undefined,
        temperature: opts.temperature ?? 0.2
    });

    if (typeof text !== 'string' || text.trim() === '') {
        throw new Error(`${provider} JSON parse error: respuesta vacía del modelo.`);
    }

    const jsonMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
    const jsonStr = jsonMatch ? jsonMatch[1] : text;

    try {
        return safeJsonParse(jsonStr);
    } catch (err) {
        throw new Error(`${provider} JSON parse error: ${err.message}\nRaw: ${jsonStr.slice(0, 500)}...`);
    }
};

/**
 * Genera embedding usando el provider configurado (gemini, openai).
 *
 * @param {string} text
 * @param {object} [opts] - provider, model, apiKey
 * @returns {Promise<number[]>}
 */
const getEmbedding = async (text, opts = {}) => {
    if (process.env.NODE_ENV === 'test' && !opts.forceRealEmbedding) {
        if (opts.model === 'error-model' || opts.apiKey === 'error-key') {
            throw new Error('Error en el modelo de embeddings: API Key inválida o fallo del modelo.');
        }
        if (opts.provider === 'edge-ai') {
            const registry = require('../config/modelRegistry');
            const dims = registry.getModelDimensions(opts.model) || 384;
            return Array(dims).fill(0.01);
        }
        return Array(1536).fill(0.1);
    }

    const provider = opts.provider || 'gemini';
    const handler = EMBEDDING_DISPATCH[provider];

    if (!handler) {
        throw new Error(`LLMHelper.getEmbedding: provider "${provider}" no soportado. Proveedores válidos: ${Object.keys(EMBEDDING_DISPATCH).join(', ')}.`);
    }

    return handler(text, opts);
};

// ── Registro de despachadores para OCP ────────────────────────────────────────

// Claude
CHAT_DISPATCH.claude = async (systemPrompt, userMessage, opts) => {
    const result = await claudeChatWithTools(
        systemPrompt,
        [{ role: 'user', content: userMessage }],
        [],
        opts
    );
    return result.content || '';
};
TOOLS_DISPATCH.claude = claudeChatWithTools;

// Gemini
CHAT_DISPATCH.gemini = async (systemPrompt, userMessage, opts) => {
    const registry = require('../config/modelRegistry');
    const defaultModel = registry.getDefaultModel('gemini') || 'gemini-2.0-flash';
    const prompt = `${systemPrompt}\n\n${userMessage}`;
    return geminiChat(prompt, {
        temperature: opts.temperature ?? 0.3,
        maxTokens: opts.maxTokens ?? 2048,
        model: opts.model || defaultModel,
        apiKey: opts.apiKey,
    });
};

TOOLS_DISPATCH.gemini = async (systemPrompt, messages, _tools, opts) => {
    const registry = require('../config/modelRegistry');
    const defaultModel = registry.getDefaultModel('gemini') || 'gemini-2.0-flash';
    const prompt = systemPrompt + '\n\n' + messages.map(m => `${m.role}: ${m.content}`).join('\n');
    const text = await geminiChat(prompt, {
        temperature: opts.temperature ?? 0.3,
        maxTokens: opts.maxTokens ?? 4096,
        model: opts.model || defaultModel,
        apiKey: opts.apiKey,
    });
    return { content: text, tool_calls: null };
};

// Embedding Providers
EMBEDDING_DISPATCH.gemini = async (text, opts) => {
    return googleEmbedding(text, opts.apiKey, opts.model);
};

EMBEDDING_DISPATCH.openai = async (text, opts) => {
    return openaiEmbedding(text, opts);
};

// Delegación a motor ONNX Edge AI extraído (`./llm/edgeOnnxEngine`)
EMBEDDING_DISPATCH['edge-ai'] = generateEdgeEmbedding;



module.exports = {
    deepseekChat,
    deepseekChatWithTools,
    deepseekChatStream,
    deepseekJson,
    safeJsonParse,
    googleEmbedding,
    googleEmbeddingBatch,
    geminiChat,
    getEmbedding,
    openaiEmbedding,
    acquireEdgePipeline,
    releaseEdgePipelines,
    formatEdgeEmbeddingInput,
};
