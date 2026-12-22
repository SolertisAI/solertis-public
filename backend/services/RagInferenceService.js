/**
 * @file RagInferenceService.js
 * @description Provider-agnostic RAG inference service.
 * Refactored (CU08) to delegate to Pure Fabrication GoF components:
 *   - `ReActInferenceTemplate` (Template Method)
 *   - `CypherRetrievalStrategy` / `VectorRetrievalStrategy` (Strategy)
 *   - `ToolExecutionFacade` (Facade + SsrfProtectionProxy + EncryptedToolHeadersDecorator)
 *   - `ChatStreamSubject` (Observer)
 *
 * Preserves the exact static API (`chat`, `retrieveRagContext`, `executeTool`) for
 * 100% backward compatibility with existing controllers and tests.
 */

'use strict';

const RagConfigRepository = require('../repositories/RagConfigRepository');
const RagNodeRepository = require('../repositories/RagNodeRepository');
const { ReActInferenceTemplate } = require('./chat/ReActInferenceTemplate');
const { selectRetrievalStrategy } = require('./chat/RetrievalStrategies');
const { toolExecutionFacade } = require('./chat/ToolExecutionFacade');

class RagInferenceService {
  /**
   * Recupera el contexto RAG mediante Cypher (si está habilitado) o vector search.
   *
   * @param {object} rag - RAG node row
   * @param {object} config - RAG config row
   * @param {string} message - Mensaje del usuario
   * @param {string} infProvider - Proveedor de inferencia
   * @param {string} infModel - Modelo de inferencia
   * @param {string} infKey - API Key de inferencia
   * @param {object} [opts] - Opciones adicionales (ej. preComputedEmbedding)
   * @returns {Promise<Array<{id, text, content}>>}
   */
  static async retrieveRagContext(rag, config, message, infProvider, infModel, infKey, opts = {}) {
    const strategy = selectRetrievalStrategy(rag, config);
    return strategy.retrieve(
      rag,
      config,
      message,
      { provider: infProvider, model: infModel, apiKey: infKey },
      opts
    );
  }

  /**
   * Ejecuta inferencia completa sobre un RAG node con stack de capacidades:
   * contexto RAG, skills, tools PROMOTED, MCP marketplace y ReAct loop.
   *
   * @param {string} ragId
   * @param {string} message
   * @param {string|null} consumerModel
   * @param {string|null} consumerApiKey
   * @param {string|null} consumerProvider
   * @param {string|null} userId
   * @param {object} [opts] - { onToken, signal, ctx, history }
   * @returns {Promise<object>} { answer, context, metrics, tool_calls, react_iterations }
   */
  static async chat(ragId, message, consumerModel = null, consumerApiKey = null, consumerProvider = null, userId = null, opts = {}) {
    const config = await RagConfigRepository.findByRagId(ragId);
    const rag = await RagNodeRepository.findByIdForInference(ragId);

    if (!config || !rag) throw new Error('Nodo RAG o configuración no encontrada.');

    const template = new ReActInferenceTemplate({
      retrievalStrategy: selectRetrievalStrategy(rag, config),
      toolFacade: toolExecutionFacade,
    });

    return template.executeInference(
      rag,
      config,
      message,
      { consumerModel, consumerApiKey, consumerProvider, userId },
      opts
    );
  }

  /**
   * Ejecuta una herramienta (MCP nativa, REST custom o MCP JSON-RPC) con protección SSRF
   * y descifrado dual-read de cabeceras.
   *
   * @param {object} toolDef
   * @param {string|object} rawArgs
   * @param {string} ragId
   * @param {string} ragOwnerId
   * @param {object} [opts]
   * @returns {Promise<any>}
   */
  static async executeTool(toolDef, rawArgs, ragId, ragOwnerId, opts = {}) {
    return toolExecutionFacade.executeTool(toolDef, rawArgs, ragId, ragOwnerId, opts);
  }
}

module.exports = RagInferenceService;
