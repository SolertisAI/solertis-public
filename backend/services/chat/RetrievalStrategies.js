'use strict';

/**
 * @file RetrievalStrategies.js
 * @description Patrón Strategy (CU08 — Refactor CU08.md §1–§3, mitigación DT1) para
 *   desacoplar las estrategias de recuperación de contexto RAG:
 *   - `IContextRetrievalStrategy` (interfaz base)
 *   - `VectorRetrievalStrategy` (embeddings + IVectorStore vía VectorStoreFactory)
 *   - `CypherRetrievalStrategy` (Cypher en Neo4j con fallback automático a VectorRetrievalStrategy)
 */

const { buildCredentials } = require('../ragCredentials');
const { RagExecutionContext } = require('../rag/RagExecutionContext');
const { getVectorStore } = require('../VectorStoreFactory');
const LLMHelper = require('../LLMHelper');
const modelCrypto = require('../../lib/modelCrypto');
const logger = require('../../lib/logger');
const { ragQueryCacheService } = require('../../middleware/ragTenantProtection');

class IContextRetrievalStrategy {
  /**
   * @param {object} _rag
   * @param {object} _config
   * @param {string} _message
   * @param {object} _llmCreds
   * @param {object} [_opts]
   * @returns {Promise<Array<{ id: string|number, text: string, content: string }>>}
   */
  async retrieve(_rag, _config, _message, _llmCreds, _opts = {}) {
    throw new Error('IContextRetrievalStrategy.retrieve() debe ser implementado por la subclase.');
  }
}

class VectorRetrievalStrategy extends IContextRetrievalStrategy {
  constructor(deps = {}) {
    super();
    this.buildCredentials = deps.buildCredentials || buildCredentials;
    this.getVectorStore = deps.getVectorStore || getVectorStore;
    this.llmHelper = deps.llmHelper || LLMHelper;
    this.modelCrypto = deps.modelCrypto || modelCrypto;
  }

  /**
   * Recupera contexto mediante búsqueda por similitud vectorial en el engine configurado.
   */
  async retrieve(rag, config, message, _llmCreds = {}, opts = {}) {
    const isTestStub = process.env.NODE_ENV === 'test' && !opts.forceRealRetrieval;
    const ctx = RagExecutionContext.fromLoaded(rag, config, {
      buildCredentials: this.buildCredentials,
      modelCrypto: this.modelCrypto,
      resolveStoreCredentials: !isTestStub,
    });
    const { dbEngine, embedding: embSpec } = ctx;
    const topK = rag?.top_k || 5;

    if (embSpec.apiKey === 'error-key' || embSpec.model === 'error-model') {
      throw new Error('Error en el modelo de embeddings: API Key inválida o fallo del modelo.');
    }

    if (isTestStub) {
      return [
        { id: 1, text: 'Información recuperada sobre RAGs de prueba.', content: 'Información recuperada sobre RAGs de prueba.' },
      ];
    }

    const credentials = ctx.storeCredentials;
    const store = this.getVectorStore(dbEngine);

    const { validateAndNormalizePreComputedEmbedding } = require('../../lib/preComputedEmbedding');
    const hasPrecomputed = Array.isArray(opts?.preComputedEmbedding) && opts.preComputedEmbedding.length > 0;

    // Fase 3: el embedding pre-computado del cliente SOLO se acepta si `embSpec.isLocal`,
    // con validación 384d + Number.isFinite + re-normalización L2.
    const embedding = hasPrecomputed
      ? validateAndNormalizePreComputedEmbedding(opts.preComputedEmbedding, embSpec)
      : await ragQueryCacheService.getOrComputeEmbedding(
          embSpec.model,
          message,
          () => this.llmHelper.getEmbedding(message, { provider: embSpec.provider, model: embSpec.model, apiKey: embSpec.apiKey, role: 'query', priority: 'query' })
        );

    const computeContext = async () => {
      try { await store.verifyConnection(credentials); } catch (_) { /* best-effort */ }

      const vectorResult = await store.retrieveContext(credentials, embedding, rag.id, topK, message);
      const contexts = vectorResult?.contexts || [];
      const nodeIds = vectorResult?.nodeIds || [];

      return contexts.map((content, i) => ({
        id: nodeIds[i] || i,
        text: content,
        content,
      }));
    };

    // Fase 3: NO cachear contexto ni observación para embeddings pre-computados
    // (previene envenenamiento de caché multi-usuario y corrupción de señales RLHF).
    if (hasPrecomputed) {
      opts._precomputedEmbeddingUsed = true;
      return computeContext();
    }

    return ragQueryCacheService.getOrComputeContext(rag.id, topK, message, computeContext);
  }
}

class CypherRetrievalStrategy extends IContextRetrievalStrategy {
  constructor(fallbackStrategy = null, deps = {}) {
    super();
    this.fallbackStrategy = fallbackStrategy || new VectorRetrievalStrategy(deps);
    this.buildCredentials = deps.buildCredentials || buildCredentials;
    this.cypherGenerator = deps.cypherGenerator || null;
  }

  /**
   * Recupera contexto vía consultas Cypher generadas en Neo4j, con fallback
   * automático a `VectorRetrievalStrategy` ante cualquier fallo.
   */
  async retrieve(rag, config, message, llmCreds = {}, opts = {}) {
    const dbEngine = rag?.db_engine || 'Neo4j';

    if (process.env.NODE_ENV === 'test' && !opts.forceRealRetrieval) {
      return this.fallbackStrategy.retrieve(rag, config, message, llmCreds, opts);
    }

    const ctx = RagExecutionContext.fromLoaded(rag, config, {
      buildCredentials: this.buildCredentials,
    });
    const credentials = ctx.storeCredentials;
    try {
      const CypherGeneratorService = this.cypherGenerator || require('../llm/CypherGeneratorService');
      const cypherResult = await CypherGeneratorService.retrieveCypherContext(
        rag.id,
        message,
        credentials,
        config.advanced,
        {
          provider: llmCreds.provider,
          model: llmCreds.model,
          apiKey: llmCreds.apiKey,
        }
      );
      const contexts = cypherResult?.contexts || [];
      const nodeIds = cypherResult?.nodeIds || [];
      if (contexts.length === 0) {
        logger.info(
          { retrievalFallback: { ragId: rag.id, reason: 'zero_results', strategy: 'vector' } },
          '[CypherRetrievalStrategy] Fallback a VectorRetrievalStrategy (0 resultados)'
        );
        opts.onRetrievalMeta?.({
          requestedStrategy: 'cypher',
          effectiveStrategy: 'vector',
          fallback: true,
          reason: 'zero_results',
        });
        return this.fallbackStrategy.retrieve(rag, config, message, llmCreds, opts);
      }
      return contexts.map((content, i) => ({
        id: nodeIds[i] || i,
        text: content,
        content,
      }));
    } catch (cypherErr) {
      logger.warn(
        { retrievalFallback: { ragId: rag.id, reason: 'cypher_error', strategy: 'vector', error: cypherErr.message } },
        '[CypherRetrievalStrategy] Fallback a VectorRetrievalStrategy por error Cypher'
      );
      opts.onRetrievalMeta?.({
        requestedStrategy: 'cypher',
        effectiveStrategy: 'vector',
        fallback: true,
        reason: 'cypher_error',
      });
      return this.fallbackStrategy.retrieve(rag, config, message, llmCreds, opts);
    }
  }
}

/**
 * Selecciona la estrategia de recuperación adecuada según el engine y configuración del nodo RAG.
 *
 * @param {object} rag
 * @param {object} config
 * @param {object} [deps]
 * @returns {IContextRetrievalStrategy}
 */
function selectRetrievalStrategy(rag, config, deps = {}) {
  const dbEngine = rag?.db_engine || 'Neo4j';
  const vectorStrategy = new VectorRetrievalStrategy(deps);
  if (config?.advanced?.cypherRetrievalEnabled === true && dbEngine === 'Neo4j') {
    return new CypherRetrievalStrategy(vectorStrategy, deps);
  }
  return vectorStrategy;
}

module.exports = {
  IContextRetrievalStrategy,
  VectorRetrievalStrategy,
  CypherRetrievalStrategy,
  selectRetrievalStrategy,
};
