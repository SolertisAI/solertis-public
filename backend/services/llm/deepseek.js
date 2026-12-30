'use strict';

/**
 * @file llm/deepseek.js
 * @description Provider DeepSeek / OpenAI-compatible para chat e inferencia.
 *
 * Extraído de LLMHelper.js (Fase 5 — SRP).
 * Compatible con cualquier API que implemente la spec OpenAI Chat Completions.
 */

const registry = require('../../config/modelRegistry');
const { fetchWithRetry, fetchStream, toQuotaExceededError } = require('./shared');

const DEEPSEEK_DEFAULT = registry.getDefaultModel('deepseek');
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || DEEPSEEK_DEFAULT;
const DEEPSEEK_BASE = process.env.DEEPSEEK_BASE || 'https://api.deepseek.com/v1';

const CHAT_DISPATCH = {};
const TOOLS_DISPATCH = {};

/**
 * Llamada a DeepSeek / OpenAI-compatible chat completions.
 * Incluye fallback automático a Gemini si el provider es 'deepseek' y falla.
 *
 * @param {string} systemPrompt
 * @param {string} userMessage
 * @param {object} [opts] - { provider, model, apiKey, temperature, maxTokens, responseFormat, geminiFallbackModel }
 * @returns {Promise<string>}
 */
const deepseekChat = async (systemPrompt, userMessage, opts = {}) => {
    if (process.env.NODE_ENV === 'test') {
        return `[Test LLM response] ${systemPrompt.slice(0, 50)}...`;
    }

    const provider = (opts.provider || 'deepseek').toLowerCase();

    const handler = CHAT_DISPATCH[provider];
    if (handler) {
        return handler(systemPrompt, userMessage, opts);
    }

    const temperature = opts.temperature ?? 0.3;
    const maxTokens = opts.maxTokens ?? 2048;
    const model = opts.model || (provider === 'openai' ? registry.getDefaultModel('chatgpt') || 'gpt-4o' : DEEPSEEK_MODEL);
    const apiKey = opts.apiKey;
    if (!apiKey) {
      throw Object.assign(
        new Error(`${provider.toUpperCase()}: No API key provided. Configure your provider API key (BYOK).`),
        { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
      );
    }
    const baseUrl = provider === 'openai' ? 'https://api.openai.com/v1' : DEEPSEEK_BASE;

    const body = {
        model,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage }
        ],
        temperature,
        max_tokens: maxTokens
    };

    if (opts.responseFormat === 'json') {
        body.response_format = { type: 'json_object' };
    }

    const response = await fetchWithRetry(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        ...(opts.signal ? { signal: opts.signal } : {}),
    });

    if (!response.ok) {
        const errBody = await response.text();
        const quotaErr = toQuotaExceededError(errBody, provider, response.status);
        if (quotaErr) throw quotaErr;
        throw new Error(`${provider.toUpperCase()} API Error (${response.status}): ${errBody}`);
    }

    const data = await response.json();
    if (!data.choices?.[0]?.message) {
        throw new Error(`${provider.toUpperCase()}: formato de respuesta inválido`);
    }

    return data.choices[0].message.content;
};

/**
 * Llamada a DeepSeek / OpenAI con soporte de tool_calls (ReAct pattern).
 * Incluye fallback a Gemini si el provider es 'deepseek'.
 *
 * @param {string} systemPrompt
 * @param {object[]} messages - Historial de mensajes en formato OpenAI.
 * @param {object[]} [tools] - Herramientas MCP disponibles.
 * @param {object} [opts]
 * @returns {Promise<{content: string|null, tool_calls: object[]|null}>}
 */
const deepseekChatWithTools = async (systemPrompt, messages, tools = [], opts = {}) => {
    if (process.env.NODE_ENV === 'test') {
        return { content: '[Test LLM tools response]', tool_calls: null };
    }

    const provider = (opts.provider || 'deepseek').toLowerCase();

    const handler = TOOLS_DISPATCH[provider];
    if (handler) {
        return handler(systemPrompt, messages, tools, opts);
    }

    const temperature = opts.temperature ?? 0.3;
    const maxTokens = opts.maxTokens ?? 4096;
    const model = opts.model || (provider === 'openai' ? registry.getDefaultModel('chatgpt') || 'gpt-4o' : DEEPSEEK_MODEL);
    const apiKey = opts.apiKey;
    if (!apiKey) {
      throw Object.assign(
        new Error(`${provider.toUpperCase()}: No API key provided. Configure your provider API key (BYOK).`),
        { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
      );
    }
    const baseUrl = provider === 'openai' ? 'https://api.openai.com/v1' : DEEPSEEK_BASE;

    const body = {
        model,
        messages: [{ role: 'system', content: systemPrompt }, ...messages],
        temperature,
        max_tokens: maxTokens
    };

    if (tools && tools.length > 0) {
        body.tools = tools.map(t => ({
            type: 'function',
            function: {
                name: t.name,
                description: t.description || '',
                parameters: t.inputSchema || { type: 'object', properties: {} }
            }
        }));
        body.tool_choice = 'auto';
    }

    const response = await fetchWithRetry(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        ...(opts.signal ? { signal: opts.signal } : {}),
    });

    if (!response.ok) {
        const errBody = await response.text();
        const quotaErr = toQuotaExceededError(errBody, provider, response.status);
        if (quotaErr) throw quotaErr;
        throw new Error(`${provider.toUpperCase()} API Error (${response.status}): ${errBody}`);
    }

    const data = await response.json();
    if (!data.choices?.[0]?.message) {
        throw new Error(`${provider.toUpperCase()}: formato de respuesta inválido`);
    }

    const msg = data.choices[0].message;
    return { content: msg.content || null, tool_calls: msg.tool_calls || null };
};

/**
 * Streaming chat via DeepSeek / OpenAI-compatible API.
 * Emite tokens en tiempo real usando SSE (Server-Sent Events).
 *
 * @param {string} systemPrompt
 * @param {string} userMessage
 * @param {object} [opts] - { provider, model, apiKey, temperature, maxTokens, onToken, signal }
 * @returns {Promise<void>}
 */
const deepseekChatStream = async (systemPrompt, userMessage, opts = {}) => {
    const provider = (opts.provider || 'deepseek').toLowerCase();
    const model = opts.model || (provider === 'openai'
      ? registry.getDefaultModel('chatgpt') || 'gpt-4o'
      : DEEPSEEK_MODEL);
    const apiKey = opts.apiKey;
    if (!apiKey) {
      throw Object.assign(
        new Error(`${provider.toUpperCase()}: No API key provided. Configure your provider API key (BYOK).`),
        { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
      );
    }
    const baseUrl = provider === 'openai' ? 'https://api.openai.com/v1' : DEEPSEEK_BASE;

    const body = {
        model,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage }
        ],
        temperature: opts.temperature ?? 0.3,
        max_tokens: opts.maxTokens ?? 2048,
        stream: true,
    };

    await fetchStream(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: opts.signal,
    }, opts.onToken);
};

module.exports = { deepseekChat, deepseekChatWithTools, deepseekChatStream, CHAT_DISPATCH, TOOLS_DISPATCH };
