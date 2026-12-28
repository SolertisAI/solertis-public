'use strict';

/**
 * @file ReActInferenceTemplate.js
 * @description Patrón Template Method (CU08 — Refactor CU08.md §1–§3) que define el
 *   esqueleto fijo de inferencia RAG + bucle ReAct (máx. 3 iteraciones):
 *   `resolveModelCredentials()` -> `loadCapabilities()` -> `retrieveContext()`
 *   -> `runReActLoop()` -> `emitAndRecord()`.
 */

const LLMHelper = require('../LLMHelper');
const SkillRepository = require('../../repositories/SkillRepository');
const ToolRepository = require('../../repositories/ToolRepository');
const McpToolRepository = require('../../repositories/McpToolRepository');
const modelCrypto = require('../../lib/modelCrypto');
const { selectRetrievalStrategy } = require('./RetrievalStrategies');
const { ChatStreamSubject } = require('./ChatStreamSubject');
const { toolExecutionFacade } = require('./ToolExecutionFacade');

const MAX_REACT_ITERATIONS = 3;
const USER_DAILY_CHAT_TTL_SECONDS = 26 * 3600;

class ReActInferenceTemplate {
  /**
   * @param {object} [options]
   * @param {import('./RetrievalStrategies').IContextRetrievalStrategy} [options.retrievalStrategy]
   * @param {ChatStreamSubject} [options.streamSubject]
   * @param {import('./ToolExecutionFacade').ToolExecutionFacade} [options.toolFacade]
   * @param {object} [options.llmHelper]
   * @param {object} [options.redisCache]
   * @param {Function} [options.nowFn]
   */
  constructor(options = {}) {
    this.retrievalStrategy = options.retrievalStrategy || null;
    this.streamSubject = options.streamSubject || new ChatStreamSubject();
    this.toolFacade = options.toolFacade || toolExecutionFacade;
    this.llmHelper = options.llmHelper || LLMHelper;
    this.redisCache = options.redisCache || null;
    this.nowFn = options.nowFn || (() => Date.now());
  }

  _getRedisCache() {
    if (this.redisCache) return this.redisCache;
    const { redisCache } = require('../../lib/redisCache');
    return redisCache;
  }

  /**
   * Limita las consultas diarias por usuario autenticado sobre un nodo RAG cuando:
   *   1. La consulta proviene EXCLUSIVAMENTE de la ventana de Chat Web (`entryPoint === 'chat_web'`).
   *      Jamás limita API Gateway (`/v1`), llamadas con `X-API-Key` (`sk-rag-...`) ni MCP.
   *   2. Se está consumiendo la API Key cifrada del creador (`llmCreds.isCreatorSponsored === true`, sin BYOK del visitante).
   *   3. El creador configuró `config.advanced.dailyChatLimitPerUser > 0` en Danger Zone.
   *   4. El usuario consultante no es el propio creador del nodo (`userId !== rag.creator_id`).
   *
   * @returns {Promise<{allowed: boolean, skipped?: boolean, reason?: string, count?: number, limit?: number}>}
   */
  async enforceUserDailyChatLimit(rag, config, llmCreds, consumerOpts = {}, opts = {}) {
    const entryPoint = opts?.ctx?.entryPoint || 'chat_web';
    if (entryPoint !== 'chat_web') {
      return { allowed: true, skipped: true, reason: 'non_web_entrypoint' };
    }

    if (!llmCreds?.isCreatorSponsored || !llmCreds.apiKey) {
      return { allowed: true, skipped: true, reason: 'byok_or_agnostic' };
    }

    const rawLimit = config?.advanced?.dailyChatLimitPerUser;
    const parsedLimit = rawLimit === undefined || rawLimit === null || rawLimit === '' ? 0 : Number(rawLimit);
    const dailyLimit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : 0;
    if (dailyLimit <= 0) {
      return { allowed: true, skipped: true, reason: 'unlimited' };
    }

    const userId = consumerOpts?.userId || opts?.ctx?.userId || null;
    if (!userId) {
      return { allowed: true, skipped: true, reason: 'no_user' };
    }

    if (rag?.creator_id && String(userId) === String(rag.creator_id)) {
      return { allowed: true, skipped: true, reason: 'owner_exempt' };
    }

    const dateStr = new Date(this.nowFn()).toISOString().slice(0, 10);
    const ragId = rag?.id || config?.rag_id || 'unknown';
    const key = `chat:daily_user:${ragId}:${userId}:${dateStr}`;

    let count = 0;
    try {
      const redis = this._getRedisCache();
      count = await redis.incrementWindow(key, USER_DAILY_CHAT_TTL_SECONDS);
    } catch (_) {
      // Fail-open ante fallo transitorio de Redis
      return { allowed: true, skipped: true, reason: 'redis_unavailable' };
    }

    if (count > dailyLimit) {
      throw Object.assign(
        new Error(
          `Has alcanzado el límite de ${dailyLimit} consulta(s) diaria(s) gratuitas en el chat de este nodo RAG. ` +
          'Ingresa tu propia API Key (BYOK) para seguir consultando hoy o vuelve mañana.'
        ),
        {
          statusCode: 429,
          code: 'USER_DAILY_CHAT_LIMIT_EXCEEDED',
          dailyLimit,
          currentCount: count,
        }
      );
    }

    return { allowed: true, count, limit: dailyLimit };
  }

  /**
   * Template Method principal de inferencia RAG + ReAct.
   *
   * @param {object} rag
   * @param {object} config
   * @param {string} message
   * @param {object} [consumerOpts] - { consumerModel, consumerApiKey, consumerProvider, userId }
   * @param {object} [opts] - { onToken, signal, ctx, history, preComputedEmbedding }
   * @returns {Promise<object>} { answer, context, metrics, tool_calls, react_iterations }
   */
  async executeInference(rag, config, message, consumerOpts = {}, opts = {}) {
    const llmCreds = this.resolveModelCredentials(config, consumerOpts, rag);
    await this.enforceUserDailyChatLimit(rag, config, llmCreds, consumerOpts, opts);
    const { skillsContext, tools } = await this.loadCapabilities(rag.id);
    let retrievalMeta = null;
    const contextNodes = await this.retrieveContext(rag, config, message, llmCreds, {
      ...opts,
      onRetrievalMeta: (meta) => {
        retrievalMeta = meta;
        opts.onRetrievalMeta?.(meta);
      },
    });
    const contextStr = JSON.stringify(contextNodes);

    const systemPrompt =
      `Eres un asistente de RAG que responde sobre el contenido del grafo y utiliza herramientas especializadas.\n\n` +
      `Contexto recuperado del grafo:\n${contextStr}\n` +
      skillsContext +
      `\nResponde con precisión basándote en el contexto y utilizando las herramientas disponibles si es necesario.`;

    const effectiveConsumerUserId = consumerOpts.userId || opts.ctx?.userId || null;
    const loopOutcome = await this.runReActLoop(systemPrompt, message, tools, llmCreds, rag, {
      ...opts,
      userId: effectiveConsumerUserId,
    });

    const promptTokens = loopOutcome.promptTokens || Math.ceil((systemPrompt.length + String(message || '').length) / 4);
    const completionTokens = loopOutcome.completionTokens || Math.ceil(loopOutcome.finalAnswer.length / 4);
    const contextTokens = Math.ceil(contextStr.length / 4);
    const answerTokens = Math.ceil(loopOutcome.finalAnswer.length / 4);
    const totalTokens = loopOutcome.totalTokens || Math.max(50, contextTokens + answerTokens);

    const result = {
      answer: loopOutcome.finalAnswer,
      context: contextNodes,
      tool_calls: loopOutcome.toolCallsHistory,
      react_iterations: loopOutcome.reactIterations,
      budgetDegraded: Boolean(loopOutcome.budgetDegraded),
      skipObservation: Array.isArray(opts?.preComputedEmbedding) && opts.preComputedEmbedding.length > 0,
      metrics: {
        tokens_used: totalTokens,
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        context_tokens: contextTokens,
        answer_tokens: answerTokens,
      },
    };

    await this.emitAndRecord(result, {
      entryPoint: opts.ctx?.entryPoint || 'chat_web',
      userId: consumerOpts.userId || opts.ctx?.userId || null,
      sessionId: opts.ctx?.sessionId,
      message,
      metadata: {
        ...(opts.ctx?.metadata || {}),
        ...(retrievalMeta ? { retrieval: retrievalMeta } : {}),
      },
    }, rag.id, opts);

    return result;
  }

  /**
   * Paso 1: Resuelve las credenciales LLM de forma uniforme para TODOS los nodos RAG
   * (cero lecturas de `process.env`):
   *   1. Nodo Agnóstico -> exige credenciales BYOK del consumidor.
   *   2. Consumidor aporta `consumerApiKey` al vuelo (BYOK) -> usa la llave del consumidor (`isCreatorSponsored: false`).
   *   3. Creador guardó su `api_key_enc` cifrada en `config.advanced.inferenceModel` -> usa `creatorApiKey` (`isCreatorSponsored: true`).
   *   4. Sin credenciales -> lanza `400 BYOK_CREDENTIALS_REQUIRED`.
   */
  resolveModelCredentials(config, consumerOpts = {}, _rag = null) {
    const configuredInfModel = config.advanced?.inferenceModel?.model || config.inference_model;
    const configuredInfProvider = config.advanced?.inferenceModel?.provider;
    const isAgnostic =
      configuredInfModel === 'Agnostic' ||
      configuredInfModel === 'agnostic' ||
      configuredInfProvider === 'agnostic';

    if (isAgnostic) {
      const { consumerModel, consumerApiKey, consumerProvider } = consumerOpts;
      if (!consumerModel || !consumerApiKey || !consumerProvider) {
        throw Object.assign(
          new Error('Nodo agnóstico (BYOK): debes proporcionar tu modelo, proveedor y API Key para consultar este RAG.'),
          { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
        );
      }
      return {
        model: consumerModel,
        apiKey: consumerApiKey,
        provider: consumerProvider,
        temperature: 0.3,
        isCreatorSponsored: false,
      };
    }

    // Si el consumidor aporta su propia llave BYOK al vuelo, usarla siempre (no consume tokens del creador)
    if (consumerOpts?.consumerApiKey) {
      return {
        model: consumerOpts.consumerModel || configuredInfModel,
        apiKey: consumerOpts.consumerApiKey,
        provider: consumerOpts.consumerProvider || configuredInfProvider || 'deepseek',
        temperature: 0.3,
        isCreatorSponsored: false,
      };
    }

    const creatorApiKey = modelCrypto.decryptModelApiKey(config.advanced?.inferenceModel)?.apiKey || '';
    if (creatorApiKey) {
      return {
        model: configuredInfModel,
        apiKey: creatorApiKey,
        provider: configuredInfProvider || 'deepseek',
        temperature: config.advanced?.inferenceModel?.temperature ?? 0.3,
        isCreatorSponsored: true,
      };
    }

    throw Object.assign(
      new Error('Este RAG gratuito requiere BYOK: ingresa tu propia API Key de LLM para realizar consultas.'),
      { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
    );
  }

  /**
   * Paso 2: Carga paralela de Skills, Tools PROMOTED y MCP Nodes del marketplace.
   */
  async loadCapabilities(ragId) {
    const [skills, promotedTools, mcpNodes] = await Promise.all([
      SkillRepository.findByRagId(ragId),
      ToolRepository.findPromotedByRagId(ragId),
      McpToolRepository.findActiveMcpNodesByRagId(ragId),
    ]);

    const skillsContext = skills.length > 0
      ? `\n\nHabilidades/Conocimientos Especializados:\n` +
        skills.map(s => `=== ${s.name} ===\n${s.description ? s.description + '\n' : ''}${s.content}`).join('\n\n')
      : '';

    const tools = [];
    for (const t of promotedTools) {
      tools.push({
        id: t.id,
        name: t.name,
        description: t.description || `Ejecuta la herramienta ${t.name}`,
        mcpUrl: t.mcp_url,
        headers: t.headers || {},
        headers_enc: t.headers_enc || null,
      });
    }
    for (const node of mcpNodes) {
      tools.push({
        name: node.tool_name,
        description: node.tool_description,
        mcpUrl: null,
        _nativeMcpNodeId: node.id,
        _nativeMcpEndpointUrl: node.endpoint_url,
        _nativeMcpTimeout: node.timeout_ms,
        inputSchema: node.input_schema,
      });
    }

    return { skillsContext, tools };
  }

  /**
   * Paso 3: Delega la recuperación de contexto a la estrategia configurada (Strategy Pattern).
   */
  async retrieveContext(rag, config, message, llmCreds, opts = {}) {
    const strategy = this.retrievalStrategy || selectRetrievalStrategy(rag, config);
    return strategy.retrieve(rag, config, message, llmCreds, opts);
  }

  /**
   * Paso 4: Ejecuta el bucle ReAct (hasta 3 iteraciones) con soporte de historial multi-turno.
   */
  async runReActLoop(systemPrompt, message, tools, llmCreds, rag, opts = {}) {
    const messages = [];
    if (Array.isArray(opts.history) && opts.history.length > 0) {
      for (const h of opts.history) {
        if (h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string') {
          messages.push({ role: h.role, content: h.content });
        }
      }
    }
    messages.push({ role: 'user', content: message });

    let finalAnswer = '';
    let reactIterations = 0;
    const toolCallsHistory = [];
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;

    for (let iter = 0; iter < MAX_REACT_ITERATIONS; iter++) {
      if (opts.signal?.aborted) break;
      reactIterations = iter + 1;

      const result = await this.llmHelper.deepseekChatWithTools(
        systemPrompt,
        messages,
        tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        {
          temperature: llmCreds.temperature,
          maxTokens: 4096,
          model: llmCreds.model,
          apiKey: llmCreds.apiKey,
          provider: llmCreds.provider,
          signal: opts.signal,
        }
      );

      if (result?.usage) {
        promptTokens += Number(result.usage.prompt_tokens) || 0;
        completionTokens += Number(result.usage.completion_tokens) || 0;
        totalTokens += Number(result.usage.total_tokens) || 0;
      }

      if (!result.tool_calls || result.tool_calls.length === 0) {
        finalAnswer = result.content || '';
        break;
      }

      messages.push({
        role: 'assistant',
        content: result.content || null,
        tool_calls: result.tool_calls.map(tc => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.function.name, arguments: tc.function.arguments },
        })),
      });

      for (const tc of result.tool_calls) {
        const toolDef = tools.find(t => t.name === tc.function.name);
        if (toolDef) {
          const toolResult = await this.toolFacade.executeTool(toolDef, tc.function.arguments, rag.id, rag.creator_id, opts);
          toolCallsHistory.push({
            id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments,
          });
          messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(toolResult) });
        }
      }

      if (iter === MAX_REACT_ITERATIONS - 1) {
        const finalResult = await this.llmHelper.deepseekChatWithTools(
          systemPrompt + '\n\nResponde con la información que tienes, sin usar herramientas adicionales.',
          messages,
          [],
          {
            temperature: llmCreds.temperature,
            maxTokens: 2048,
            model: llmCreds.model,
            apiKey: llmCreds.apiKey,
            provider: llmCreds.provider,
            signal: opts.signal,
          }
        );
        if (finalResult?.usage) {
          promptTokens += Number(finalResult.usage.prompt_tokens) || 0;
          completionTokens += Number(finalResult.usage.completion_tokens) || 0;
          totalTokens += Number(finalResult.usage.total_tokens) || 0;
        }
        finalAnswer = finalResult.content || '';
      }
    }

    return {
      finalAnswer,
      reactIterations,
      toolCallsHistory,
      promptTokens,
      completionTokens,
      totalTokens,
    };
  }

  /**
   * Paso 5: Emisión progresiva de tokens a observadores + registro fire-and-forget de observación.
   */
  async emitAndRecord(result, ctx, ragId, opts = {}) {
    const hasObservers = this.streamSubject && this.streamSubject.observers.size > 0;
    const hasCallback = typeof opts.onToken === 'function';

    if ((hasObservers || hasCallback) && result.answer) {
      const chunks = result.answer.match(/[\s\S]{1,4}/g) || [result.answer];
      for (const chunk of chunks) {
        if (opts.signal?.aborted) break;
        if (hasCallback) opts.onToken(chunk);
        if (hasObservers) this.streamSubject.notifyToken(chunk);
        await new Promise(r => setImmediate(r));
      }
    }

    // Fase 1.2/3: omitir la grabación de observación en respuestas degradadas por presupuesto
    // o con embedding pre-computado por el cliente, para no corromper las señales de
    // Aprendizaje Continuo (utility_signals / pending_knowledge_items).
    if (!result.budgetDegraded && !result.skipObservation) {
      try {
        const ObservationRecorderService = require('../ObservationRecorderService');
        ObservationRecorderService.recordFromRagChat(result, ctx, ragId);
      } catch (_) {
        /* el recorder nunca debe romper la inferencia */
      }
    }
  }
}

module.exports = {
  ReActInferenceTemplate,
  MAX_REACT_ITERATIONS,
};
