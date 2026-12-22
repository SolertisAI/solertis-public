'use strict';

/**
 * @file UnifiedIngestionPipeline.js
 * @description Patrón Template Method (CU02 — DT1, DT4, DT6) que unifica la ingesta
 *   de archivos estáticos (PDF/MD), fuentes SQL y Edge AI con:
 *   1. Pre-guards (`OwnershipGuard` → `SsrfGuard`)
 *   2. Extracción polimórfica (`ISourceExtractorStrategy`)
 *   3. Post-guards (`ContentHashDeduplicationGuard` SHA-256 → `VectorDimensionGuard` 400)
 *   4. Semántica y embeddings (omitidos en Edge AI)
 *   5. Encolado atómico en Transactional Outbox vía RPC `atomic_enqueue_ingestion_outbox`
 *      (`rag_chunk_hashes` + `rag_sync_outbox` + `data_sources.status = 'syncing'`)
 *   6. Post-procesamiento (tracking de `sql_source_configs.last_ingested_vector_ids`).
 */

const crypto = require('crypto');
const defaultSupabase = require('../../lib/supabase');
const {
  OwnershipGuard,
  SsrfGuard,
  ContentHashDeduplicationGuard,
  VectorDimensionGuard,
} = require('./IngestionGuardChain');
const { getExtractorStrategy } = require('./ExtractorStrategies');
const { ingestionInfrastructureFactory } = require('./IngestionInfrastructureFactory');
const { embedText, resolveEmbeddingConfig } = require('./Embedder');
const { resolveIngestionConfig, extractWithARoG } = require('./Extractor');
const { hybridConceptExtractionStrategy } = require('./strategies/HybridConceptAndMassiveCurationStrategy');
const { SqlSourceConfig } = require('../../domain/DomainEntities');

/**
 * Clase abstracta Template Method (`AbstractIngestionPipeline`).
 */
class AbstractIngestionPipeline {
  constructor(deps = {}) {
    this.supabase = deps.supabaseClient || defaultSupabase;
    this.infraFactory = deps.infraFactory || ingestionInfrastructureFactory;
    this.ownershipGuard = deps.ownershipGuard || new OwnershipGuard(deps);
    this.ssrfGuard = deps.ssrfGuard || new SsrfGuard(deps);
    this.dedupGuard = deps.dedupGuard || new ContentHashDeduplicationGuard(deps);
    this.dimensionGuard = deps.dimensionGuard || new VectorDimensionGuard(deps);
    this.embedFn = deps.embedText || embedText;
    this.resolveEmbeddingConfigFn = deps.resolveEmbeddingConfig || resolveEmbeddingConfig;
    this.extractSemanticsFn = deps.extractWithARoG || extractWithARoG;
    this.resolveIngestionConfigFn = deps.resolveIngestionConfig || resolveIngestionConfig;
    this.strategyDeps = deps;
  }

  /**
   * Método plantilla invariante: ejecuta todo el flujo de ingesta idempotente + outbox.
   *
   * @param {object} context
   * @returns {Promise<object>}
   */
  async executeIngestion(context) {
    // 1. Guardas previas a extracción (Ownership + SSRF)
    await this.ownershipGuard.handle(context);
    await this.ssrfGuard.handle(context);

    // 2. Extracción polimórfica vía Strategy
    context.rawChunks = await this.extractRawChunks(context);

    // 3. Guardas post-extracción: Deduplicación SHA-256 (DT4) + Validación de dimensión (DT6)
    await this.dedupGuard.handle(context);

    if (context.deduplicated || !context.chunksToIngest || context.chunksToIngest.length === 0) {
      // Fase 2 (Decisión 1A): si es el lote final (aunque 100% deduplicado), verificar si hay
      // eventos outbox pendientes para esta fuente; si hay → 'syncing' + wake(); si no hay → 'completed'.
      // Si es un lote intermedio deduplicado, refrescar updated_at para el heartbeat del Janitor.
      if (context.dataSourceId) {
        const nowIso = new Date().toISOString();
        if (context.isLastBatch !== false) {
          const { count: pendingCount, error: countErr } = await this.supabase
            .from('rag_sync_outbox')
            .select('id', { count: 'exact', head: true })
            .eq('data_source_id', context.dataSourceId)
            .in('status', ['pending', 'processing', 'failed']);

          const nextStatus = (!countErr && Number(pendingCount) > 0) ? 'syncing' : 'completed';
          const { error: updErr } = await this.supabase
            .from('data_sources')
            .update({ status: nextStatus, updated_at: nowIso })
            .eq('id', context.dataSourceId);
          if (updErr) throw updErr;

          if (nextStatus === 'syncing') {
            const { ragSyncOutboxWorker } = require('../../workers/RagSyncOutboxWorker');
            ragSyncOutboxWorker.wake();
          }
        } else {
          await this.supabase
            .from('data_sources')
            .update({ updated_at: nowIso })
            .eq('id', context.dataSourceId);
        }
      }
      return {
        chunksProcessed: 0,
        nodesCreated: 0,
        deduplicated: true,
        deduplicatedCount: context.deduplicatedCount || context.rawChunks.length,
        sourceId: context.dataSourceId || context.sourceId || null,
      };
    }

    await this.dimensionGuard.handle(context);

    // 4. Semántica y embeddings (si aplica según tipo de fuente)
    let preparedChunks = await this.extractSemanticsIfNeeded(context.chunksToIngest, context);
    preparedChunks = await this.generateEmbeddingsIfNeeded(preparedChunks, context);

    // 5. Encolado atómico en Outbox (rag_chunk_hashes + rag_sync_outbox + data_sources.status='syncing')
    const outboxResult = await this.enqueueToOutbox(preparedChunks, context);

    // 6. Post-procesamiento (e.g. sql_source_configs.last_ingested_vector_ids)
    await this.postProcess(outboxResult, preparedChunks, context);

    return {
      chunksProcessed: preparedChunks.length,
      nodesCreated: preparedChunks.length,
      deduplicated: false,
      deduplicatedCount: context.deduplicatedCount || 0,
      sourceId: context.dataSourceId || context.sourceId || null,
      outboxId: outboxResult.outboxId,
      status: 'syncing',
      vectorIds: preparedChunks.map((c) => c.vector_id),
    };
  }

  // Hooks sobreescribibles
  async extractRawChunks() {
    throw new Error('extractRawChunks debe implementarse en subclase');
  }
  async extractSemanticsIfNeeded(chunks) {
    return chunks;
  }
  async generateEmbeddingsIfNeeded(chunks) {
    return chunks;
  }
  async enqueueToOutbox() {
    throw new Error('enqueueToOutbox debe implementarse en subclase');
  }
  async postProcess() {
    // Hook opcional
  }
}

/**
 * Implementación concreta `UnifiedIngestionPipeline`.
 */
class UnifiedIngestionPipeline extends AbstractIngestionPipeline {
  async extractRawChunks(context) {
    const strategy = context.extractorStrategy || getExtractorStrategy(context.sourceType, this.strategyDeps);
    return strategy.extract(context);
  }

  async extractSemanticsIfNeeded(chunks, context) {
    if (context.sourceType === 'edge_ai' || context.sourceType === 'sql_db' || context.skipSemantics) {
      return chunks;
    }

    const ingConfig = await this.resolveIngestionConfigFn(context.ragId);
    const useHybridStrategy =
      context.curationMode === 'smart_massive' ||
      chunks.some((c) => Array.isArray(c.concepts) && c.concepts.length > 0);

    if (useHybridStrategy) {
      let llmBudget = Number(context.maxLlmConceptCalls) || 25;
      const enriched = [];
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        const hadDeterministic = Array.isArray(ch.concepts) && ch.concepts.length >= 2;
        const res = await hybridConceptExtractionStrategy.extractConcepts(ch, {
          index: i,
          ragId: context.ragId,
          ingestionConfig: ingConfig,
          llmBudgetRemaining: llmBudget,
        });
        if (!hadDeterministic && res.concepts.length > 0 && ingConfig?.apiKey && llmBudget > 0) {
          llmBudget -= 1;
        }
        enriched.push({
          ...ch,
          concepts: res.concepts,
          relations: res.relations,
        });
      }
      return enriched;
    }

    const enriched = [];
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      try {
        const extraction = await this.extractSemanticsFn(ch.content, i, ingConfig);
        enriched.push({
          ...ch,
          concepts: Array.isArray(extraction?.entities)
            ? extraction.entities.map((e) => ({
                name: String(e.name || e.mid || 'unknown'),
                type: String(e.type || 'Concepto'),
                mid: String(e.mid || `m.auto_${i}`),
              }))
            : ch.concepts || [],
          relations: Array.isArray(extraction?.relations) ? extraction.relations : ch.relations || [],
        });
      } catch {
        enriched.push(ch);
      }
    }
    return enriched;
  }

  async generateEmbeddingsIfNeeded(chunks, context) {
    if (context.sourceType === 'edge_ai') {
      return chunks.map((ch) => ({
        ...ch,
        vector_id: ch.vector_id || `${context.ragId}_${ch.content_hash.slice(0, 16)}`,
      }));
    }

    const embeddingConfig = await this.resolveEmbeddingConfigFn(context.ragId);
    const embedded = [];
    for (const ch of chunks) {
      const embedding = Array.isArray(ch.embedding) && ch.embedding.length > 0
        ? ch.embedding
        : await this.embedFn(context.ragId, ch.content, embeddingConfig);

      embedded.push({
        ...ch,
        embedding,
        vector_id: ch.vector_id || `${context.ragId}_${ch.content_hash.slice(0, 16)}`,
      });
    }
    return embedded;
  }

  async _resolveTargetEngine(context) {
    if (context.targetEngine) {
      return this.infraFactory.normalizeTargetEngine(context.targetEngine);
    }

    const { data: cfg } = await this.supabase
      .from('rag_configs')
      .select('pinecone_api_key_enc, neo4j_uri, embedding_model, embedding_model_version')
      .eq('rag_id', context.ragId)
      .maybeSingle();

    if (cfg) {
      context._resolvedEmbeddingModelVersion =
        context.embeddingModelVersion || cfg.embedding_model_version || cfg.embedding_model || null;
      if (cfg.pinecone_api_key_enc) return 'pinecone';
      if (cfg.neo4j_uri) return 'neo4j';
    }

    return 'neo4j';
  }

  async enqueueToOutbox(chunks, context) {
    const targetEngine = await this._resolveTargetEngine(context);
    const embeddingDimension =
      context.detectedEmbeddingDimension ||
      (chunks[0] && Array.isArray(chunks[0].embedding) ? chunks[0].embedding.length : null);
    const embeddingModelVersion =
      context.embeddingModelVersion || context._resolvedEmbeddingModelVersion || null;

    const chunkHashesPayload = chunks.map((ch) => ({
      content_hash: ch.content_hash,
      vector_id: ch.vector_id || `${context.ragId}_${ch.content_hash.slice(0, 16)}`,
      embedding_dimension: Array.isArray(ch.embedding) ? ch.embedding.length : embeddingDimension,
      embedding_model_version: embeddingModelVersion,
    }));

    const outboxPayload = {
      source: {
        sourceId: context.dataSourceId || context.sourceId || null,
        name: context.sourceName || context.fileName || 'ingested_source',
        description: context.sourceDesc || `${context.sourceType} ingest`,
      },
      chunks: chunks.map((ch) => ({
        chunkId: ch.chunkId,
        vector_id: ch.vector_id,
        content_hash: ch.content_hash,
        content: ch.content,
        embedding: ch.embedding,
        concepts: ch.concepts || [],
        relations: ch.relations || [],
        metadata: ch.metadata || {},
      })),
    };

    const idempotencyKey =
      context.idempotencyKey ||
      `rag-sync-${context.ragId}-${context.dataSourceId || crypto.randomUUID()}-${chunks[0].content_hash.slice(0, 12)}`;

    const { data, error } = await this.supabase.rpc('atomic_enqueue_ingestion_outbox', {
      p_rag_id: context.ragId,
      p_data_source_id: context.dataSourceId || null,
      p_target_engine: targetEngine,
      p_operation: 'upsert_chunks',
      p_chunks: chunkHashesPayload,
      p_payload: outboxPayload,
      p_idempotency_key: idempotencyKey,
      p_embedding_dimension: embeddingDimension,
      p_embedding_model_version: embeddingModelVersion,
      p_is_final_batch: context.isLastBatch !== false,
    });

    if (error) {
      throw error;
    }

    if (data && data.success === false) {
      const err = new Error(data.message || 'Error encolando evento de ingesta en outbox.');
      err.statusCode = 400;
      throw err;
    }

    // Wake-on-enqueue: arranca la sincronización en <1s (no-op en tests/sin start).
    try {
      const { ragSyncOutboxWorker } = require('../../workers/RagSyncOutboxWorker');
      ragSyncOutboxWorker.wake();
    } catch (_) {
      // Non-fatal
    }

    return {
      outboxId: data?.outbox_id || null,
      insertedChunks: data?.inserted_chunks ?? chunkHashesPayload.length,
      targetEngine,
    };
  }

  async postProcess(outboxResult, chunks, context) {
    if (context.sourceType === 'sql_db' && context.dataSourceId) {
      const vectorIds = chunks.map((c) => c.vector_id).filter(Boolean);
      await SqlSourceConfig.updateIngestionStatus(
        context.dataSourceId,
        'syncing',
        vectorIds,
        { supabase: this.supabase }
      );
    }
  }
}

module.exports = {
  AbstractIngestionPipeline,
  UnifiedIngestionPipeline,
};
