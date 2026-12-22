'use strict';

/**
 * @file OpenAICompatibilityAdapter.js
 * @description Patrón Adapter (CU11 — Refactor CU11.md §1–§3):
 *   Traduce los DTOs de entrada/salida del protocolo OpenAI (`/v1/models` y
 *   `/v1/chat/completions`) al contrato interno de `RagInferenceService` y `LLMHelper`,
 *   calcula métricas reales de tokens (elimina el hardcodeo `prompt_tokens: 50`)
 *   y persiste el metering en `api_key_usage_logs` (esquema Phase 1a).
 */

const logger = require('../../lib/logger');

class OpenAICompatibilityAdapter {
  /**
   * Traduce el payload de `POST /v1/chat/completions` al contrato interno de inferencia.
   *
   * @param {object} openAiBody - `{ model, messages, stream, ... }`
   * @param {object} context - `{ ragId, ragSlug, providerCredentials }`
   * @returns {{ model: string, baseModel: string, routeProvider: string, isRagModel: boolean, userMessage: string, history: Array, stream: boolean }}
   */
  toInternalInferenceRequest(openAiBody = {}, context = {}) {
    const { model = '', messages = [], stream = false } = openAiBody;
    const { ragId, ragSlug, providerCredentials } = context;

    const normalizedMessages = Array.isArray(messages) ? messages : [];
    const lastMsg = normalizedMessages[normalizedMessages.length - 1];
    const userMessage = typeof lastMsg?.content === 'string'
      ? lastMsg.content
      : (Array.isArray(lastMsg?.content)
        ? lastMsg.content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('\n')
        : '');

    const history = normalizedMessages.length > 1
      ? normalizedMessages
          .slice(0, -1)
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .map((m) => ({ role: m.role, content: m.content }))
      : [];

    const isRagModel = ragId
      ? Boolean(
          (ragSlug && model?.endsWith(`-${ragSlug}`)) ||
          model?.endsWith(`-rag_${ragId.slice(0, 8)}`)
        )
      : false;

    let baseModel = model;
    if (isRagModel) {
      const ragSuffix = ragSlug || (ragId ? `rag_${ragId.slice(0, 8)}` : null);
      if (ragSuffix && model.endsWith(`-${ragSuffix}`)) {
        baseModel = model.slice(0, -(ragSuffix.length + 1));
      }
    }

    const routeProvider = providerCredentials?.providerName || 'openai';

    return {
      model,
      baseModel,
      routeProvider,
      isRagModel,
      userMessage,
      history,
      stream: Boolean(stream),
    };
  }

  /**
   * Formatea el listado de modelos al contrato OpenAI `GET /v1/models`.
   */
  toOpenAIModelsList(models = []) {
    return {
      object: 'list',
      data: models,
    };
  }

  /**
   * Calcula métricas reales de tokens sin ningún valor hardcodeado (`prompt_tokens: 50` eliminado).
   *
   * @param {object|null} inferenceResult
   * @param {string} userMessage
   * @param {string} answerText
   * @param {number} emittedChars
   * @returns {{ promptTokens: number, completionTokens: number, totalTokens: number }}
   */
  computeUsageMetrics(inferenceResult, userMessage = '', answerText = '', emittedChars = 0) {
    const metrics = inferenceResult?.metrics || {};
    const estimatedPrompt = Math.max(0, Math.ceil(String(userMessage || '').length / 4));
    const estimatedCompletion = Math.max(0, Math.ceil((answerText ? String(answerText).length : emittedChars) / 4));

    const promptTokens = Number(metrics.prompt_tokens) > 0
      ? Number(metrics.prompt_tokens)
      : (Number(metrics.context_tokens) > 0 ? Number(metrics.context_tokens) : estimatedPrompt);

    const completionTokens = Number(metrics.completion_tokens) > 0
      ? Number(metrics.completion_tokens)
      : (Number(metrics.answer_tokens) > 0 ? Number(metrics.answer_tokens) : estimatedCompletion);

    const totalTokens = Number(metrics.tokens_used) > 0
      ? Number(metrics.tokens_used)
      : (promptTokens + completionTokens);

    return {
      promptTokens,
      completionTokens,
      totalTokens,
    };
  }

  /**
   * Formatea una respuesta síncrona `chat.completion` de OpenAI con tokens reales.
   */
  toOpenAIChatCompletion(model, answer, usage = {}) {
    const promptTokens = Number(usage.promptTokens) || 0;
    const completionTokens = Number(usage.completionTokens) || 0;
    const totalTokens = Number(usage.totalTokens) || (promptTokens + completionTokens);

    return {
      id: `chatcmpl-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: answer },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
      },
    };
  }

  /**
   * Formatea un chunk incremental `chat.completion.chunk` de OpenAI para SSE.
   */
  toOpenAIStreamChunk(model, token, id = null, created = null) {
    return {
      id: id || `chatcmpl-${Date.now()}`,
      object: 'chat.completion.chunk',
      created: created || Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          delta: { content: token },
          finish_reason: null,
        },
      ],
    };
  }

  /**
   * Registra metering real en `api_key_usage_logs` (esquema Phase 1a, best-effort).
   */
  async logUsageToDb(supabaseClient, entry) {
    if (!entry?.api_key_id) return;
    try {
      const db = supabaseClient || require('../../lib/supabase');
      await db.from('api_key_usage_logs').insert({
        api_key_id: entry.api_key_id,
        user_id: entry.user_id || null,
        rag_id: entry.rag_id || null,
        escrow_hold_id: entry.escrow_hold_id || null,
        endpoint: entry.endpoint || '/v1/chat/completions',
        model: entry.model || null,
        status_code: entry.status_code ?? 200,
        aborted: Boolean(entry.aborted),
        latency_ms: Math.max(0, Number(entry.latency_ms) || 0),
        prompt_tokens: Math.max(0, Number(entry.prompt_tokens) || 0),
        completion_tokens: Math.max(0, Number(entry.completion_tokens) || 0),
        total_tokens: Math.max(0, Number(entry.total_tokens) || 0),
        cost_cents: Math.max(0, Number(entry.cost_cents) || 0),
      });
    } catch (logErr) {
      logger.warn({ err: logErr }, '[OpenAICompatibilityAdapter] Error best-effort al insertar api_key_usage_logs');
    }
  }
}

const openAICompatibilityAdapter = new OpenAICompatibilityAdapter();

module.exports = {
  OpenAICompatibilityAdapter,
  openAICompatibilityAdapter,
};
