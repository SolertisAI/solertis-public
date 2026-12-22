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

class ReActInferenceTemplate {
  /**
   * @param {object} [options]
   * @param {import('./RetrievalStrategies').IContextRetrievalStrategy} [options.retrievalStrategy]
   * @param {ChatStreamSubject} [options.streamSubject]
   * @param {import('./ToolExecutionFacade').ToolExecutionFacade} [options.toolFacade]
   * @param {object} [options.llmHelper]
   */
  constructor(options = {}) {
    this.retrievalStrategy = options.retrievalStrategy || null;
    this.streamSubject = options.streamSubject || new ChatStreamSubject();
    this.toolFacade = options.toolFacade || toolExecutionFacade;
    this.llmHelper = options.llmHelper || LLMHelper;
    this.metricsCollector = options.metricsCollector || null;
    this.healthGovernor = options.healthGovernor || null;
  }

  _getMetricsCollector() {
    if (this.metricsCollector) return this.metricsCollector;
    const { systemMetricsCollector } = require('../monitoring/SystemMetricsCollector');
    return systemMetricsCollector;
  }

  _getHealthGovernor() {
    if (this.healthGovernor) return this.healthGovernor;
    const { systemHealthGovernor } = require('../monitoring/SystemHealthGovernor');
    return systemHealthGovernor;
  }

  /**
   * Freno financiero independiente (`LLM_BUDGET_GUARD`):
   * Protege el saldo de `DEEPSEEK_API_KEY` en RAGs `aura_personal` rechazando únicamente
   * consultas sin BYOK con `429 SUBSIDIZED_LLM_DAILY_LIMIT` cuando se excede el tope diario.
   */
  /**
   * Consume UNA unidad del presupuesto subsidiado (si aplica: `aura_personal` + llave de plataforma).
   * @returns {Promise<{allowed: boolean, skipped?: boolean, count?: number, limit?: number}>}
   */
  async _consumeSubsidizedBudgetUnit(rag, llmCreds) {
    if (!llmCreds?.isPlatformSubsidized || !llmCreds.apiKey) {
      return { allowed: true, skipped: true };
    }

    const storageTier = rag?.storage_tier || 'byodb';
    if (storageTier !== 'aura_personal') {
      return { allowed: true, skipped: true };
    }

    const collector = this._getMetricsCollector();
    const budget = await collector.consumeSubsidizedLlmCall();

    if (budget.thresholdCrossed) {
      try {
        this._getHealthGovernor().reportLlmBudgetEvent(budget);
      } catch (_) {
        // fail-safe
      }
    }

    return budget;
  }

  async enforceSubsidizedLlmBudget(rag, llmCreds) {
    const budget = await this._consumeSubsidizedBudgetUnit(rag, llmCreds);

    if (budget.skipped) {
      return budget;
    }

    if (!budget.allowed) {
      throw Object.assign(
        new Error(
          'Se alcanzó el límite diario de consultas subsidiadas de la plataforma. ' +
          'Ingresa tu propia API Key (BYOK) gratuita o personal para continuar consultando este RAG.'
        ),
        {
          statusCode: 429,
          code: 'SUBSIDIZED_LLM_DAILY_LIMIT',
          dailyLimit: budget.limit,
          currentCount: budget.count,
        }
      );
    }

    return budget;
  }

  /**
   * Respuesta degradada no-vacía ante agotamiento de cupo a mitad del bucle ReAct.
   */
  _degradedBudgetAnswer() {
    return 'Alcanzamos el límite diario de consultas subsidiadas de la plataforma durante esta consulta. ' +
      'Puedes continuar configurando tu propia API Key (BYOK) o reintentando más tarde.';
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
    await this.enforceSubsidizedLlmBudget(rag, llmCreds);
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
   * Paso 1: Resuelve las credenciales LLM:
   * - En RAGs oficiales (`storage_tier === 'aura_personal'`) permite subsidiar con `DEEPSEEK_API_KEY` de plataforma.
   * - En RAGs comunitarios gratuitos (`render_community`) o agnósticos exige BYOK del creador (`api_key_enc`) o del consumidor (`consumerApiKey`).
   */
  resolveModelCredentials(config, consumerOpts = {}, rag = null) {
    const configuredInfModel = config.advanced?.inferenceModel?.model || config.inference_model;
    const configuredInfProvider = config.advanced?.inferenceModel?.provider;
    // Seguridad: solo confiar en rag.storage_tier (columna inmutable de rag_nodes), jamás en config.advanced.storageTier
    const storageTier = rag?.storage_tier || 'byodb';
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
        isPlatformSubsidized: false,
      };
    }

    const creatorApiKey = modelCrypto.decryptModelApiKey(config.advanced?.inferenceModel)?.apiKey || '';
    if (creatorApiKey) {
      return {
        model: configuredInfModel,
        apiKey: creatorApiKey,
        provider: configuredInfProvider || 'deepseek',
        temperature: config.advanced?.inferenceModel?.temperature ?? 0.3,
        isPlatformSubsidized: false,
      };
    }

    // Si el consumidor aporta su propia llave al vuelo, usarla siempre
    if (consumerOpts?.consumerApiKey) {
      return {
        model: consumerOpts.consumerModel || configuredInfModel,
        apiKey: consumerOpts.consumerApiKey,
        provider: consumerOpts.consumerProvider || configuredInfProvider || 'deepseek',
        temperature: 0.3,
        isPlatformSubsidized: false,
      };
    }

    // Solo la capa oficial (aura_personal) o entorno de pruebas usa la llave de plataforma
    if (storageTier === 'aura_personal' || process.env.NODE_ENV === 'test') {
      return {
        model: configuredInfModel,
        apiKey: process.env.DEEPSEEK_API_KEY || '',
        provider: configuredInfProvider || 'deepseek',
        temperature: config.advanced?.inferenceModel?.temperature ?? 0.3,
        isPlatformSubsidized: storageTier === 'aura_personal',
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

      // Fase 1.2: descontar 1 unidad por cada iteración adicional (iter > 0).
      if (iter > 0) {
        const extraBudget = await this._consumeSubsidizedBudgetUnit(rag, llmCreds);
        if (!extraBudget.allowed) {
          return {
            finalAnswer: this._degradedBudgetAnswer(),
            reactIterations,
            toolCallsHistory,
            promptTokens,
            completionTokens,
            totalTokens,
            budgetDegraded: true,
          };
        }
      }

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
        // Fase 1.2: descontar 1 unidad para la llamada final forzada.
        const finalBudget = await this._consumeSubsidizedBudgetUnit(rag, llmCreds);
        if (!finalBudget.allowed) {
          return {
            finalAnswer: this._degradedBudgetAnswer(),
            reactIterations,
            toolCallsHistory,
            promptTokens,
            completionTokens,
            totalTokens,
            budgetDegraded: true,
          };
        }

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
