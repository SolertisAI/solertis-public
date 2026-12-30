'use strict';

/**
 * @file llm/claude.js
 * @description Provider Anthropic Claude para chat con soporte de tool_calls.
 *
 * Extraído de LLMHelper.js (Fase 5 — SRP).
 * Traduce payloads estilo OpenAI a la estructura de Anthropic Messages API.
 */

const registry = require('../../config/modelRegistry');
const { fetchWithRetry } = require('./shared');

/**
 * Llama a Anthropic Claude Messages API traduciendo los payloads de OpenAI.
 *
 * @param {string} systemPrompt
 * @param {object[]} messages - Mensajes en formato OpenAI chat.
 * @param {object[]} [tools] - Tools MCP a proveer a Claude.
 * @param {object} [opts] - model, temperature, maxTokens, apiKey
 * @returns {Promise<{content: string|null, tool_calls: object[]|null}>}
 */
const claudeChatWithTools = async (systemPrompt, messages, tools = [], opts = {}) => {
    const temperature = opts.temperature ?? 0.3;
    const maxTokens = opts.maxTokens ?? 4096;
    const model = opts.model || registry.getDefaultModel('claude') || 'claude-3-5-sonnet-20241022';
    const apiKey = opts.apiKey;

    if (!apiKey) {
        throw Object.assign(
            new Error('Claude: se requiere apiKey propia (BYOK) configurada en el nodo RAG.'),
            { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
        );
    }

    // Traducir historial de OpenAI a Anthropic Messages format
    const anthropicMessages = messages
        .filter(m => m.role !== 'system')
        .map(m => {
            if (m.role === 'user') {
                return { role: 'user', content: m.content };
            }
            if (m.role === 'assistant') {
                if (m.tool_calls && m.tool_calls.length > 0) {
                    const contentBlocks = [];
                    if (m.content) {
                        contentBlocks.push({ type: 'text', text: m.content });
                    }
                    m.tool_calls.forEach(tc => {
                        let parsedInput = {};
                        try {
                            parsedInput = typeof tc.function.arguments === 'string'
                                ? JSON.parse(tc.function.arguments)
                                : (tc.function.arguments || {});
                        } catch (e) {
                            console.warn(`[Claude] Error parseando argumentos de tool: ${e.message}`);
                        }
                        contentBlocks.push({
                            type: 'tool_use',
                            id: tc.id,
                            name: tc.function.name,
                            input: parsedInput
                        });
                    });
                    return { role: 'assistant', content: contentBlocks };
                }
                return { role: 'assistant', content: m.content || '' };
            }
            if (m.role === 'tool') {
                return {
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: m.tool_call_id,
                            content: m.content || ''
                        }
                    ]
                };
            }
            return { role: 'user', content: m.content || '' };
        });

    const anthropicTools = tools.map(t => ({
        name: t.name,
        description: t.description || '',
        input_schema: t.inputSchema || {
            type: 'object',
            properties: {}
        }
    }));

    const body = {
        model,
        max_tokens: maxTokens,
        temperature,
        system: systemPrompt,
        messages: anthropicMessages
    };

    if (anthropicTools.length > 0) {
        body.tools = anthropicTools;
    }

    const response = await fetchWithRetry('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify(body),
        ...(opts.signal ? { signal: opts.signal } : {}),
    });

    if (!response.ok) {
        const errBody = await response.text();
        throw new Error(`Claude API Error (${response.status}): ${errBody}`);
    }

    const data = await response.json();
    let content = '';
    const tool_calls = [];

    if (Array.isArray(data.content)) {
        data.content.forEach(block => {
            if (block.type === 'text') {
                content += block.text;
            } else if (block.type === 'tool_use') {
                tool_calls.push({
                    id: block.id,
                    type: 'function',
                    function: {
                        name: block.name,
                        arguments: JSON.stringify(block.input)
                    }
                });
            }
        });
    }

    return {
        content: content || null,
        tool_calls: tool_calls.length > 0 ? tool_calls : null
    };
};

module.exports = { claudeChatWithTools };
