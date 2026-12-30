'use strict';

/**
 * @file RagSyncOutboxWorker.js
 * @description Worker relé del Transactional Outbox `rag_sync_outbox`.
 *
 * Responsabilidades:
 *   - Reclamar lotes atómicamente vía RPC `claim_outbox_event_atomic` (`FOR UPDATE SKIP LOCKED`).
 *   - Ejecutar sincronización idempotente hacia Neo4j (`MERGE`) o Pinecone (`upsert`).
 *   - Actualizar `data_sources.status`: `syncing` → `completed` en éxito, o `failed` al pasar a `dead_letter`.
 *   - Reintentar errores transitorios con backoff exponencial (`next_retry_at = now + 2^attempts * baseDelay`).
 *   - Transicionar a `status = 'dead_letter'` cuando `attempts >= max_attempts`.
 *   - Purgar eventos `completed` con antigüedad mayor a 30 días (`purgeCompleted`).
 *
 * Referencias:
 *   - D_Componentes_Global_Refactorizado.md (§2–§5)
 *   - D_Entidad_Relacion_Refactorizado.md (§2.2, §3.3)
 *   - Refactor CU02.md
 */

const defaultSupabase = require('../lib/supabase');
const defaultLogger = require('../lib/logger');
const defaultNeo4jHelper = require('../services/Neo4jHelper');
const defaultPineconeHelper = require('../services/vector-stores/PineconeHelper');
const { buildCredentials: defaultBuildCredentials } = require('../services/ragCredentials');
const { AdaptivePollScheduler } = require('../lib/AdaptivePollScheduler');

const OUTBOX_TABLE = 'rag_sync_outbox';
const DEFAULT_POLL_INTERVAL_MS = 3000;
const DEFAULT_MAX_POLL_INTERVAL_MS = 15000;
const DEFAULT_LOCK_SECONDS = 120;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_BASE_DELAY_MS = 5000;
const DEFAULT_MAX_DELAY_MS = 3600000; // 1 hora

class RagSyncOutboxWorker {
  /**
   * @param {object} [options]
   * @param {object} [options.supabaseClient]
   * @param {object} [options.logger]
   * @param {object} [options.neo4jHelper]
   * @param {object} [options.pineconeHelper]
   * @param {Function} [options.buildCredentials]
   * @param {number} [options.pollIntervalMs=3000]
   * @param {number} [options.lockSeconds=120]
   * @param {number} [options.batchSize=10]
   * @param {number} [options.baseDelayMs=5000]
   * @param {number} [options.maxDelayMs=3600000]
   */
  constructor(options = {}) {
    this.supabase = options.supabaseClient || defaultSupabase;
    this.logger = options.logger || defaultLogger;
    this.neo4jHelper = options.neo4jHelper || defaultNeo4jHelper;
    this.pineconeHelper = options.pineconeHelper || defaultPineconeHelper;
    this.buildCredentials = options.buildCredentials || defaultBuildCredentials;

    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxPollIntervalMs = Math.max(
      options.maxPollIntervalMs ?? DEFAULT_MAX_POLL_INTERVAL_MS,
      this.pollIntervalMs
    );
    this.lockSeconds = options.lockSeconds ?? DEFAULT_LOCK_SECONDS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;

    this._scheduler = new AdaptivePollScheduler({
      minIntervalMs: this.pollIntervalMs,
      maxIntervalMs: this.maxPollIntervalMs,
    });
    this._started = false;
    this._isProcessing = false;
    this._inFlightPromise = null;
  }

  /**
   * Getter de compatibilidad para tests (`phase1.outboxAndSsrf.test.js`):
   * refleja el timer subyacente del `AdaptivePollScheduler`.
   */
  get _timer() {
    return this._scheduler ? this._scheduler._timer : null;
  }

  /**
   * Inicia el polling periódico del outbox (nunca se auto-inicia al hacer require).
   */
  start() {
    if (this._started) return;
    this._started = true;
    this._scheduler.start(async () => {
      const stats = await this.processBatch();
      // Drenar de inmediato solo si el lote salió lleno (evita 1 RPC vacía extra).
      return stats.claimed >= this.batchSize;
    });
    this.logger.info(
      { pollIntervalMs: this.pollIntervalMs, maxPollIntervalMs: this.maxPollIntervalMs, batchSize: this.batchSize },
      '[RagSyncOutboxWorker] Iniciado'
    );
  }

  /**
   * Wake-on-enqueue: despierta el poll local inmediatamente (no-op si no está iniciado).
   */
  wake() {
    if (!this._started) return;
    this._scheduler.wake();
  }

  /**
   * Detiene el polling de forma limpia.
   */
  stop() {
    this._scheduler.stop();
    this._started = false;
    this.logger.info('[RagSyncOutboxWorker] Detenido');
  }

  /**
   * Detiene nuevos claims/polls y espera a que el lote en curso finalice o venza `timeoutMs`.
   * @param {number} [timeoutMs=10000]
   * @returns {Promise<{ drained: boolean, timedOut: boolean }>}
   */
  async drain(timeoutMs = 10000) {
    this.stop();
    if (!this._inFlightPromise && !this._isProcessing) {
      return { drained: true, timedOut: false };
    }

    const inFlight = this._inFlightPromise;
    let timer = null;
    let timedOut = false;

    try {
      if (inFlight) {
        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, timeoutMs);
          if (typeof timer.unref === 'function') timer.unref();
        });
        await Promise.race([inFlight, timeoutPromise]);
      } else {
        const deadline = Date.now() + timeoutMs;
        while (this._isProcessing && Date.now() < deadline) {
          await new Promise((resolve) => {
            timer = setTimeout(resolve, 25);
            if (typeof timer.unref === 'function') timer.unref();
          });
        }
        timedOut = this._isProcessing;
      }

      if (timedOut) {
        this.logger.warn({ timeoutMs }, '[RagSyncOutboxWorker] drain() alcanzó timeout con lote aún en vuelo');
      } else {
        this.logger.info('[RagSyncOutboxWorker] drain() completado limpiamente');
      }

      return { drained: !timedOut, timedOut };
    } finally {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
  }

  /**
   * Reclama y procesa un lote de eventos pendientes de `rag_sync_outbox`.
   *
   * @returns {Promise<{ claimed: number, completed: number, retried: number, deadLettered: number }>}
   */
  async processBatch() {
    if (this._isProcessing) {
      return { claimed: 0, completed: 0, retried: 0, deadLettered: 0 };
    }

    this._isProcessing = true;
    let resolveInFlight;
    this._inFlightPromise = new Promise((resolve) => {
      resolveInFlight = resolve;
    });
    const stats = { claimed: 0, completed: 0, retried: 0, deadLettered: 0 };

    try {
      const { data: events, error: claimError } = await this.supabase.rpc(
        'claim_outbox_event_atomic',
        {
          p_table_name: OUTBOX_TABLE,
          p_lock_seconds: this.lockSeconds,
          p_batch_size: this.batchSize,
        }
      );

      if (claimError) {
        this.logger.error(
          { err: claimError },
          '[RagSyncOutboxWorker] Fallo al reclamar eventos vía claim_outbox_event_atomic'
        );
        throw claimError;
      }

      const batch = Array.isArray(events) ? events : [];
      stats.claimed = batch.length;

      for (const event of batch) {
        const outcome = await this._processSingleEvent(event);
        if (outcome === 'completed') stats.completed += 1;
        else if (outcome === 'dead_letter') stats.deadLettered += 1;
        else stats.retried += 1;
      }

      return stats;
    } finally {
      this._isProcessing = false;
      resolveInFlight();
      this._inFlightPromise = null;
    }
  }

  /**
   * Procesa un evento reclamado y persiste su transición de estado final o de reintento.
   *
   * @param {object} event
   * @returns {Promise<'completed'|'failed'|'dead_letter'>}
   */
  async _processSingleEvent(event) {
    try {
      await this._executeOperation(event);

      const nowIso = new Date().toISOString();
      const { error: updateOutboxErr } = await this.supabase
        .from(OUTBOX_TABLE)
        .update({
          status: 'completed',
          processed_at: nowIso,
          locked_until: null,
          last_error: null,
          updated_at: nowIso,
        })
        .eq('id', event.id);

      if (updateOutboxErr) {
        throw updateOutboxErr;
      }

      if (event.data_source_id && (event.operation === 'upsert_chunks' || event.operation === 'consolidate')) {
        // Solo marcar 'completed' cuando no queden otros lotes pendientes/procesando/fallidos de esa fuente.
        let hasRemaining = false;
        try {
          const outboxTbl = this.supabase.from(OUTBOX_TABLE);
          if (outboxTbl && typeof outboxTbl.select === 'function') {
            const q = outboxTbl.select('id', { count: 'exact', head: true });
            if (q && typeof q.eq === 'function') {
              const q2 = q.eq('data_source_id', event.data_source_id);
              if (q2 && typeof q2.in === 'function') {
                const { count: remainingOutbox, error: remErr } = await q2.in('status', ['pending', 'processing', 'failed']);
                if (!remErr && Number(remainingOutbox) > 0) {
                  hasRemaining = true;
                }
              }
            }
          }
        } catch (_) {
          // Compatibilidad con mocks simples en tests unitarios
        }

        if (!hasRemaining) {
          const dsQuery = this.supabase
            .from('data_sources')
            .update({
              status: 'completed',
              updated_at: nowIso,
            })
            .eq('id', event.data_source_id);
          const { error: dsErr } = await (typeof dsQuery.neq === 'function'
            ? dsQuery.neq('status', 'uploading')
            : dsQuery);

          if (dsErr) {
            this.logger.warn(
              { err: dsErr, dataSourceId: event.data_source_id, eventId: event.id },
              '[RagSyncOutboxWorker] Outbox completado, pero falló actualización de data_sources.status'
            );
          }
        }
      }

      return 'completed';
    } catch (err) {
      return await this._handleEventFailure(event, err);
    }
  }

  /**
   * Resuelve credenciales y despacha la operación idempotente sobre Neo4j o Pinecone.
   *
   * @param {object} event
   */
  async _executeOperation(event) {
    const engine = String(event.target_engine || '').toLowerCase();
    const operation = event.operation;
    const payload = event.payload || {};
    const ragId = event.rag_id;

    if (engine !== 'neo4j' && engine !== 'pinecone') {
      throw new Error(`Motor destino no soportado en rag_sync_outbox: ${event.target_engine}`);
    }

    const credentials = await this._resolveCredentials(ragId, engine, payload);

    if (engine === 'neo4j') {
      await this._executeNeo4jOperation(credentials, ragId, operation, payload, event);
      return;
    }

    await this._executePineconeOperation(credentials, ragId, operation, payload, event);
  }

  /**
   * Ejecuta operaciones idempotentes en Neo4j.
   */
  async _executeNeo4jOperation(credentials, ragId, operation, payload, event) {
    switch (operation) {
      case 'upsert_chunks': {
        const chunks = payload.chunks || [];
        if (typeof this.neo4jHelper.mergeChunksIdempotent === 'function') {
          await this.neo4jHelper.mergeChunksIdempotent(
            credentials,
            ragId,
            chunks,
            {
              sourceId: payload.source?.sourceId || event.data_source_id || null,
              outboxEventId: event.id,
            }
          );
        } else {
          const normalizedPayload = {
            source: payload.source || {
              sourceId: event.data_source_id || payload.sourceId || event.id,
              name: payload.sourceName || 'outbox-source',
              description: payload.sourceDescription || '',
            },
            chunks,
          };
          await this.neo4jHelper.bulkInsertKnowledge(credentials, normalizedPayload, ragId);
        }

        // Actualizar contadores de almacenamiento y nodos del RAG (sin romper tests con mocks mínimos)
        if (chunks.length > 0 && typeof this.supabase.rpc === 'function') {
          try {
            const bytesDelta = chunks.reduce((acc, c) => acc + Buffer.byteLength(String(c?.content || ''), 'utf8'), 0);
            await this.supabase.rpc('atomic_increment_rag_storage_usage', {
              p_rag_id: ragId,
              p_bytes_delta: bytesDelta,
              p_nodes_delta: chunks.length,
            });
          } catch (_) {
            // Non-fatal
          }
        }
        return;
      }
      case 'delete_source': {
        const sourceId = payload.sourceId || event.data_source_id;
        await this.neo4jHelper.runQuery(
          credentials,
          `MATCH (f:Fuente {source_id: $sourceId, rag_id: $ragId})
           OPTIONAL MATCH (f)-[:CHUNK_N]->(d)
           WHERE d:Dato OR d:DatoRAG
           DETACH DELETE f, d`,
          { sourceId, ragId }
        );
        return;
      }
      case 'prune_nodes': {
        const nodeIds = Array.isArray(payload.nodeIds) ? payload.nodeIds : [];
        if (nodeIds.length === 0) return;
        await this.neo4jHelper.runQuery(
          credentials,
          `UNWIND $nodeIds AS nid
           MATCH (d:Dato {chunk_id: nid, rag_id: $ragId})
           DETACH DELETE d`,
          { nodeIds, ragId }
        );
        return;
      }
      case 'restore_nodes': {
        if (typeof this.neo4jHelper.restoreNodesSnapshot === 'function') {
          await this.neo4jHelper.restoreNodesSnapshot(credentials, ragId, payload);
        } else if (Array.isArray(payload.chunks) && payload.chunks.length > 0) {
          await this.neo4jHelper.bulkInsertKnowledge(credentials, payload, ragId);
        }
        return;
      }
      case 'consolidate': {
        const sourceId = payload.sourceId || event.data_source_id;
        await this.neo4jHelper.runQuery(
          credentials,
          `MATCH (f:Fuente {source_id: $sourceId, rag_id: $ragId})-[:CHUNK_N]->(d:Dato {rag_id: $ragId})
           SET d.frequency_level = 1`,
          { sourceId, ragId }
        );
        return;
      }
      default:
        throw new Error(`Operación Neo4j no soportada: ${operation}`);
    }
  }

  /**
   * Ejecuta operaciones idempotentes en Pinecone.
   */
  async _executePineconeOperation(credentials, ragId, operation, payload, event) {
    switch (operation) {
      case 'upsert_chunks': {
        const vectors = Array.isArray(payload.vectors)
          ? payload.vectors
          : (payload.chunks || []).map((chunk) => ({
              id: chunk.vector_id || chunk.content_hash || chunk.chunkId,
              values: chunk.embedding || [],
              metadata: {
                content: chunk.content || '',
                content_hash: chunk.content_hash || null,
                source_id: payload.source?.sourceId || event.data_source_id || null,
                outbox_event_id: event.id,
                // Fase 1.3 (Decisión 3A): escribir `frequency_level: 1` por defecto.
                frequency_level: 1,
              },
            }));

        if (vectors.length > 0) {
          await this.pineconeHelper.upsertVectors(credentials, ragId, vectors);
          // Fase 1.3: mantener paridad de contabilidad de almacenamiento con Neo4j.
          try {
            const bytesDelta = vectors.reduce(
              (acc, v) => acc + Buffer.byteLength(String(v?.metadata?.content || ''), 'utf8'),
              0
            );
            await this.supabase.rpc('atomic_increment_rag_storage_usage', {
              p_rag_id: ragId,
              p_bytes_delta: bytesDelta,
              p_nodes_delta: vectors.length,
            });
          } catch (_) {
            // Non-fatal
          }
        }
        return;
      }
      case 'delete_source':
      case 'prune_nodes': {
        const ids = payload.vectorIds || payload.nodeIds || [];
        if (ids.length > 0) {
          await this.pineconeHelper.deleteVectors(credentials, ragId, ids);
        }
        return;
      }
      case 'restore_nodes': {
        const vectors = Array.isArray(payload.vectors) ? payload.vectors : [];
        if (vectors.length > 0) {
          await this.pineconeHelper.upsertVectors(credentials, ragId, vectors);
        }
        return;
      }
      case 'consolidate': {
        const ids = payload.vectorIds || [];
        for (const id of ids) {
          await this.pineconeHelper.updateVectorMetadata(credentials, ragId, id, {
            frequency_level: 1,
          });
        }
        return;
      }
      default:
        throw new Error(`Operación Pinecone no soportada: ${operation}`);
    }
  }

  /**
   * Resuelve credenciales del motor destino desde payload o `rag_configs`.
   */
  async _resolveCredentials(ragId, engine, payload) {
    if (payload && payload.credentials) {
      return payload.credentials;
    }

    const { RAG_CONFIG_CREDENTIALS } = require('../lib/queryHelpers');
    const { data: config, error } = await this.supabase
      .from('rag_configs')
      .select(RAG_CONFIG_CREDENTIALS)
      .eq('rag_id', ragId)
      .single();

    if (error || !config) {
      throw new Error(`No se encontró rag_configs para rag_id=${ragId}: ${error?.message || 'not found'}`);
    }

    let ragMeta = null;
    if (engine === 'neo4j' && !config.neo4j_uri) {
      try {
        const res = await this.supabase
          .from('rag_nodes')
          .select('id, storage_tier, db_engine')
          .eq('id', ragId)
          .single();
        ragMeta = res?.data || null;
      } catch (_) {
        ragMeta = null;
      }
    }

    const engineKey = engine === 'neo4j' ? 'Neo4j' : 'Pinecone';
    return this.buildCredentials(engineKey, config, ragMeta);
  }

  /**
   * Gestiona fallo de evento: backoff exponencial o transición a `dead_letter` + `data_sources.status = 'failed'`.
   *
   * @param {object} event
   * @param {Error} err
   * @returns {Promise<'failed'|'dead_letter'>}
   */
  async _handleEventFailure(event, err) {
    const attempts = Number(event.attempts || 1);
    const maxAttempts = Number(event.max_attempts || 5);
    const errMsg = String(err?.message || err || 'Unknown error').slice(0, 1000);
    const nowIso = new Date().toISOString();

    if (attempts >= maxAttempts) {
      const { error: dlqErr } = await this.supabase
        .from(OUTBOX_TABLE)
        .update({
          status: 'dead_letter',
          locked_until: null,
          next_retry_at: null,
          last_error: errMsg,
          updated_at: nowIso,
        })
        .eq('id', event.id);

      if (dlqErr) {
        this.logger.error(
          { err: dlqErr, eventId: event.id },
          '[RagSyncOutboxWorker] Error moviendo evento a dead_letter'
        );
      }

      if (event.data_source_id) {
        const { error: dsErr } = await this.supabase
          .from('data_sources')
          .update({
            status: 'failed',
            updated_at: nowIso,
          })
          .eq('id', event.data_source_id);

        if (dsErr) {
          this.logger.error(
            { err: dsErr, dataSourceId: event.data_source_id, eventId: event.id },
            '[RagSyncOutboxWorker] Error marcando data_sources.status = failed'
          );
        }
      }

      this.logger.error(
        { eventId: event.id, ragId: event.rag_id, attempts, maxAttempts, lastError: errMsg },
        '[RagSyncOutboxWorker] Evento movido a dead_letter (alerta operativa)'
      );
      return 'dead_letter';
    }

    const delayMs = Math.min(Math.pow(2, attempts) * this.baseDelayMs, this.maxDelayMs);
    const nextRetryAt = new Date(Date.now() + delayMs).toISOString();

    const { error: retryErr } = await this.supabase
      .from(OUTBOX_TABLE)
      .update({
        status: 'failed',
        locked_until: null,
        next_retry_at: nextRetryAt,
        last_error: errMsg,
        updated_at: nowIso,
      })
      .eq('id', event.id);

    if (retryErr) {
      this.logger.error(
        { err: retryErr, eventId: event.id },
        '[RagSyncOutboxWorker] Error programando reintento en rag_sync_outbox'
      );
    }

    this.logger.warn(
      { eventId: event.id, ragId: event.rag_id, attempts, maxAttempts, nextRetryAt, lastError: errMsg },
      '[RagSyncOutboxWorker] Fallo transitorio; programado reintento con backoff exponencial'
    );
    return 'failed';
  }

  /**
   * Purga eventos `completed` más antiguos que `olderThanDays` días.
   * Los eventos `dead_letter` se preservan para diagnóstico y reprocesamiento manual.
   *
   * @param {number} [olderThanDays=30]
   * @returns {Promise<number>} cantidad de filas eliminadas
   */
  async purgeCompleted(olderThanDays = 30) {
    const cutoffIso = new Date(Date.now() - olderThanDays * 24 * 3600 * 1000).toISOString();
    const { data, error } = await this.supabase
      .from(OUTBOX_TABLE)
      .delete()
      .eq('status', 'completed')
      .lt('processed_at', cutoffIso)
      .select('id');

    if (error) {
      this.logger.error(
        { err: error, olderThanDays, cutoffIso },
        '[RagSyncOutboxWorker] Error purgando eventos completados'
      );
      throw error;
    }

    const purgedCount = Array.isArray(data) ? data.length : 0;
    this.logger.info(
      { purgedCount, olderThanDays },
      '[RagSyncOutboxWorker] Purga de eventos completados finalizada'
    );
    return purgedCount;
  }
}

const ragSyncOutboxWorker = new RagSyncOutboxWorker();

module.exports = {
  RagSyncOutboxWorker,
  ragSyncOutboxWorker,
};
