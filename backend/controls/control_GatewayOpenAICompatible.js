'use strict';

/**
 * @file control_GatewayOpenAICompatible.js
 * @description Controlador BCE de Fabricación Pura (CU11 — Refactor CU11.md §1–§3):
 *   Implementa `IGatewayTarget`:
 *   - `listAvailableModels(context)`: consulta `ModelRegistry` y adapta a OpenAI `/v1/models`
 *   - `executeChatCompletion(req, res, context)`: traduce petición vía
 *     `OpenAICompatibilityAdapter` y selecciona `SSEStreamStrategy` o `JSONResponseStrategy`
 */

const modelRegistry = require('../config/modelRegistry');
const RagInferenceService = require('../services/RagInferenceService');
const { openAICompatibilityAdapter } = require('../services/gateway/OpenAICompatibilityAdapter');
const { SSEStreamStrategy, JSONResponseStrategy } = require('../services/gateway/ResponseStrategies');

class ControlGatewayOpenAICompatible {
  /**
   * @param {object} [deps]
   * @param {object} [deps.adapter]
   * @param {object} [deps.modelRegistry]
   * @param {object} [deps.ragInferenceService]
   * @param {SSEStreamStrategy} [deps.sseStrategy]
   * @param {JSONResponseStrategy} [deps.jsonStrategy]
   */
  constructor(deps = {}) {
    this.adapter = deps.adapter || openAICompatibilityAdapter;
    this.modelRegistry = deps.modelRegistry || modelRegistry;
    this.ragInferenceService = deps.ragInferenceService || RagInferenceService;
    this.sseStrategy = deps.sseStrategy || new SSEStreamStrategy();
    this.jsonStrategy = deps.jsonStrategy || new JSONResponseStrategy();
  }

  /**
   * Retorna el catálogo de modelos disponibles en formato OpenAI `GET /v1/models`.
   */
  async listAvailableModels(context = {}) {
    const { ragId, ragSlug } = context;
    const models = this.modelRegistry.listModels(null, ragId, ragSlug || '');
    return this.adapter.toOpenAIModelsList(models);
  }

  /**
   * Ejecuta `POST /v1/chat/completions` delegando en la estrategia SSE o JSON.
   */
  async executeChatCompletion(req, res, context = {}) {
    const internalReq = this.adapter.toInternalInferenceRequest(req.body || {}, context);
    const { callerUserId, ragId, providerCredentials } = context;

    const strategy = internalReq.stream ? this.sseStrategy : this.jsonStrategy;

    const targetCall = async ({ stream, onToken, signal }) => {
      if (internalReq.isRagModel && ragId) {
        return this.ragInferenceService.chat(
          ragId,
          internalReq.userMessage,
          internalReq.baseModel,
          providerCredentials?.apiKey,
          internalReq.routeProvider,
          callerUserId,
          {
            onToken: stream ? onToken : undefined,
            signal,
            history: internalReq.history,
            ctx: { entryPoint: 'openai_compat', userId: callerUserId },
          }
        );
      }

      const LLMHelper = require('../services/LLMHelper');
      if (stream) {
        await LLMHelper.deepseekChatStream('', internalReq.userMessage, {
          provider: internalReq.routeProvider,
          apiKey: providerCredentials?.apiKey,
          model: internalReq.baseModel,
          onToken,
          signal,
        });
        return null;
      }

      return LLMHelper.deepseekChat('', internalReq.userMessage, {
        provider: internalReq.routeProvider,
        apiKey: providerCredentials?.apiKey,
        model: internalReq.baseModel,
      });
    };

    const outcome = await strategy.executeAndDeliver(
      res,
      req,
      targetCall,
      this.adapter,
      internalReq.model,
      {
        isRagModel: internalReq.isRagModel,
        ragId,
        callerUserId,
        userMessage: internalReq.userMessage,
      }
    );

    return {
      ...outcome,
      model: internalReq.model,
    };
  }
}

const controlGatewayOpenAICompatible = new ControlGatewayOpenAICompatible();

module.exports = {
  ControlGatewayOpenAICompatible,
  controlGatewayOpenAICompatible,
};
