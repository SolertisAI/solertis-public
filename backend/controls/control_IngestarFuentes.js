'use strict';

/**
 * @file control_IngestarFuentes.js
 * @description Controlador BCE de Fabricación Pura (CU02 — Ingestar Fuentes:
 *   PDF/Markdown, SQL y Edge AI con Outbox Transaccional y Deduplicación SHA-256).
 *
 * Responsabilidades:
 *   - `registrarYEncolarFuente(ragId, userId, sourceData)`: registra `data_sources`
 *     (+ `sql_source_configs` si aplica) y encola trabajo asíncrono.
 *   - `eliminarFuente(ragId, sourceId, userId)`: elimina fuente y limpia datos externos.
 *   - `iniciarIngestaSql(ragId, userId, sourceId)`: valida ownership y encola `ingest-sql`.
 *   - `ingestarChunksEdge(ragId, userId, payload)`: ejecuta `UnifiedIngestionPipeline`
 *     con `EdgeAiExtractorStrategy` (SHA-256 dedup + `VectorDimensionGuard` + `atomic_enqueue_ingestion_outbox`).
 *   - `ejecutarPipelineEnWorker(context)`: ejecuta `UnifiedIngestionPipeline` desde workers.
 */

const defaultSupabase = require('../lib/supabase');
const defaultRagNodeRepository = require('../repositories/RagNodeRepository');
const defaultSourceManagerService = require('../services/SourceManagerService');
const { UnifiedIngestionPipeline } = require('../services/ingestion/UnifiedIngestionPipeline');
const { communityQuotaGuard } = require('../services/rag/CommunityQuotaAndHardCapGuard');
const { RagNode, RagConfig, DataSource, SqlSourceConfig } = require('../domain/DomainEntities');

class ControlIngestarFuentes {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.supabase = deps.supabaseClient || defaultSupabase;
    this.ragNodeRepository = deps.ragNodeRepository || defaultRagNodeRepository;
    this.sourceManagerService = deps.sourceManagerService || defaultSourceManagerService;
    this.pipeline = deps.pipeline || new UnifiedIngestionPipeline(deps);
    this.jobQueueService = deps.jobQueueService || null;
  }

  /**
   * Consulta infraestructura de cola de trabajos (`job_queue`) para detectar jobs activos.
   * @private
   */
  async _findActiveSqlIngestionJob(ragId) {
    const { data: activeJob } = await this.supabase
      .from('job_queue')
      .select('id')
      .eq('rag_id', ragId)
      .in('type', ['ingest-sql-source', 'consolidate-sql-data'])
      .in('status', ['created', 'processing'])
      .limit(1);
    return Array.isArray(activeJob) && activeJob.length > 0 ? activeJob[0] : null;
  }

  /**
   * Registra una fuente de datos (`static_file` o `sql_db`) y encola su ingesta si corresponde.
   *
   * @param {string} ragId
   * @param {string} userId
   * @param {object} sourceData
   * @returns {Promise<object>}
   */
  async _assertCommunityQuotaIfNeeded(ragId, userId, incomingBytes = 0, incomingNodes = 0) {
    try {
      const node = await RagNode.findById(ragId, {
        supabase: this.supabase,
        fields: 'id, storage_tier',
      });
      if (node && node.storage_tier === 'render_community') {
        const admission = await communityQuotaGuard.checkAdmission({
          userId,
          incomingBytes,
          incomingNodes,
          isNewRag: false,
        });
        if (!admission.allowed) {
          const err = new Error(admission.message);
          err.statusCode = admission.status || 503;
          err.code = admission.code;
          err.waitlistRequired = admission.waitlistRequired;
          throw err;
        }
      }
    } catch (err) {
      if (err.code && (err.code.includes('COMMUNITY') || err.code.includes('USER_FREE'))) {
        throw err;
      }
    }
  }

  async registrarYEncolarFuente(ragId, userId, sourceData) {
    const incomingBytes = Buffer.byteLength(String(sourceData?.content || ''), 'utf8');
    await this._assertCommunityQuotaIfNeeded(ragId, userId, incomingBytes, Math.ceil(incomingBytes / 1500));
    return this.sourceManagerService.addSource(ragId, userId, sourceData);
  }

  /**
   * Elimina una fuente de datos y sus datos asociados.
   *
   * @param {string} ragId
   * @param {string} sourceId
   * @param {string} userId
   * @returns {Promise<boolean>}
   */
  async eliminarFuente(ragId, sourceId, userId) {
    return this.sourceManagerService.deleteSource(ragId, sourceId, userId);
  }

  /**
   * Dispara la ingesta asíncrona de una fuente SQL ya configurada (`POST /:id/sources/:sourceId/ingest`).
   *
   * @param {string} ragId
   * @param {string} userId
   * @param {string} sourceId
   * @returns {Promise<{ statusCode: number, body: object }>}
   */
  async iniciarIngestaSql(ragId, userId, sourceId) {
    await this.ragNodeRepository.verifyOwnership(ragId, userId);

    const node = await RagNode.findById(ragId, {
      supabase: this.supabase,
      fields: 'creator_id, db_engine',
    });

    if (!node) {
      const err = new Error(`RAG no encontrado: ${ragId}`);
      err.statusCode = 404;
      throw err;
    }

    const source = await DataSource.findByIdAndRag(sourceId, ragId, {
      supabase: this.supabase,
      fields: 'id, type',
    });

    if (!source) {
      const error = new Error('Fuente de datos no encontrada.');
      error.statusCode = 404;
      throw error;
    }

    if (source.type !== 'sql_db') {
      const error = new Error(
        'Esta fuente no es de tipo SQL. Solo las fuentes sql_db pueden ser ingestadas automáticamente.'
      );
      error.statusCode = 400;
      throw error;
    }

    // Evitar duplicados solo si existe un job activo en la cola
    const sqlConfig = await SqlSourceConfig.findByDataSourceId(sourceId, {
      supabase: this.supabase,
      fields: 'id, ingestion_status',
    });

    if (sqlConfig && sqlConfig.ingestion_status === 'ingesting') {
      const activeJob = await this._findActiveSqlIngestionJob(ragId);

      if (activeJob) {
        return {
          statusCode: 200,
          body: {
            message: 'La ingesta SQL ya se encuentra en progreso.',
            data: { status: 'RUNNING', jobId: activeJob.id },
          },
        };
      }

      await SqlSourceConfig.updateStatusById(sqlConfig.id, 'pending', null, {
        supabase: this.supabase,
      });
    }

    const dbEngine = node.db_engine || 'Neo4j';

    await SqlSourceConfig.updateStatusByDataSourceId(sourceId, 'ingesting', null, {
      supabase: this.supabase,
    });

    await DataSource.updateStatus(sourceId, 'ingesting', null, {
      supabase: this.supabase,
    });

    // Las credenciales (Neo4j multi-tenant / BYODB / Pinecone) se resuelven
    // internamente en el handler `ingest-sql-source` vía `buildCredentials` (sin persistir secretos en job_queue).
    const jq = this.jobQueueService || require('../services/JobQueueService');
    const jobId = await jq.enqueue('ingest-sql-source', {
      ragId,
      sourceId,
      dbEngine,
    });

    return {
      statusCode: 202,
      body: {
        message: 'Ingesta SQL encolada. Consulta el progreso via GET /api/jobs/:jobId.',
        data: { jobId, status: 'RUNNING' },
      },
    };
  }

  /**
   * Ingesta de chunks pre-vectorizados Edge AI:
   *   1. Verifica ownership y existencia del payload.
   *   2. Upsert de `data_sources` (status `'ingesting'` → `'syncing'` vía outbox RPC).
   *   3. Ejecuta `UnifiedIngestionPipeline` (`ContentHashDeduplicationGuard` +
   *      `VectorDimensionGuard` + `atomic_enqueue_ingestion_outbox`).
   *
   * @param {string} ragId
   * @param {string} userId
   * @param {object} payload - { sourceId?, fileName?, chunks: [...] }
   * @returns {Promise<object>}
   */
  async ingestarChunksEdge(ragId, userId, payload) {
    await this.ragNodeRepository.verifyOwnership(ragId, userId);

    const {
      sourceId = `edge_src_${Date.now()}`,
      fileName = 'edge_ingest.txt',
      chunks,
      idempotencyKey,
      targetEngine,
      isLastBatch = true,
    } = payload || {};

    if (!Array.isArray(chunks) || chunks.length === 0) {
      // Fase 2: el lote final puede venir 100% deduplicado (0 chunks nuevos) y aun así debe commitear.
      if (isLastBatch === false) {
        const err = new Error('Se requiere un array "chunks" no vacío para lotes intermedios.');
        err.statusCode = 400;
        throw err;
      }
    }

    const safeChunks = Array.isArray(chunks) ? chunks : [];

    // Upsert data_sources a través de la entidad DataSource antes de encolar en outbox
    let dataSourceId = null;
    const existingSource = await DataSource.findBySourceId(ragId, sourceId, {
      supabase: this.supabase,
    });

    // Fase 2: validar la cuota total SOLO en el Lote 1 (evita invocaciones redundantes
    // de get_community_tier_usage en cada lote de un mismo archivo).
    if (!existingSource || !existingSource.id) {
      const incomingBytes = safeChunks.reduce((acc, c) => acc + Buffer.byteLength(String(c?.content || ''), 'utf8'), 0);
      await this._assertCommunityQuotaIfNeeded(ragId, userId, incomingBytes, safeChunks.length);
    }

    if (existingSource && existingSource.id) {
      dataSourceId = existingSource.id;
    } else {
      const inserted = await DataSource.create(
        {
          rag_id: ragId,
          type: 'static_file',
          source_id: sourceId,
          name: fileName,
          description: `Edge AI Ingest: ${fileName}`,
          status: 'uploading',
        },
        { supabase: this.supabase }
      );
      dataSourceId = inserted.id;
    }

    return this.pipeline.executeIngestion({
      ragId,
      userId,
      skipOwnership: true, // ya verificada arriba
      sourceType: 'edge_ai',
      dataSourceId,
      sourceId,
      fileName,
      sourceName: fileName,
      sourceDesc: `Edge AI Ingest: ${fileName}`,
      chunks: safeChunks,
      idempotencyKey,
      targetEngine,
      isLastBatch,
    });
  }

  /**
   * Punto de entrada para workers asíncronos (`JobQueueService`).
   *
   * @param {object} context
   * @returns {Promise<object>}
   */
  async ejecutarPipelineEnWorker(context) {
    return this.pipeline.executeIngestion({
      ...context,
      skipOwnership: true,
    });
  }
}

const control_IngestarFuentes = new ControlIngestarFuentes();

module.exports = {
  ControlIngestarFuentes,
  control_IngestarFuentes,
};
