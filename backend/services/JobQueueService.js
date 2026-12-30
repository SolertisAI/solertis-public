/**
 * @file JobQueueService.js
 * @description Cola de trabajos asíncrona sobre Supabase PostgreSQL con
 *   bloqueo atómico (SKIP LOCKED via UPDATE ... RETURNING) para evitar
 *   colisiones entre workers concurrentes.
 *
 * Handlers registrados:
 *   - 'ingest-file':           Crea RAG + ejecuta IngestionPipelineService en background
 *   - 'evaluate-ragas':        Ejecuta RagasEvaluationService en background
 *   - 'ingest-contribution':   Ingiere contribución RLHF a Neo4j en background
 *   - 'ingest-sql-source':     Ingiere datos de base SQL externa → Staging
 *   - 'consolidate-sql-data':  Valida y promueve/rechaza nodos SQL staging
 *   - 'mcp-payout':            Acredita earnings MCP al creador (idempotente)
 */

'use strict';

const supabase = require('../lib/supabase');
const nodeCrypto = require('crypto');
const { RagExecutionContext } = require('./rag/RagExecutionContext');
const logger = require('../lib/logger');
const { AdaptivePollScheduler } = require('../lib/AdaptivePollScheduler');
const { registerExtractedHandlers } = require('../workers/handlers');

const MIN_POLL_INTERVAL_MS = 1000;
const MAX_POLL_INTERVAL_MS = 15000;
const LOCK_TTL_MS = 300000; // 5 minutos — si un worker crashea, el job se libera
const HEARTBEAT_INTERVAL_MS = 90000; // 90 segundos — extiende locked_until durante ejecuciones largas
const LOCK_RECONCILE_INTERVAL_MS = 60000; // reconciliación de locks expirados, separada del polling
const INSTANCE_ID = `worker_${nodeCrypto.randomUUID().slice(0, 8)}`;

// D8: Configuración de reintentos con backoff exponencial
const MAX_RETRIES = 3;          // Máximo número de reintentos por job
const INITIAL_RETRY_MS = 5000;  // Espera inicial: 5 segundos
const MAX_RETRY_MS = 300000;    // Espera máxima: 5 minutos

/**
 * Calcula el delay (ms) para el siguiente reintento usando backoff exponencial con jitter.
 * Fórmula: min(INITIAL_RETRY_MS * 2^attempt, MAX_RETRY_MS) + jitter
 * @param {number} attempt - Número de intento actual (0-indexed)
 * @returns {number} Delay en milisegundos
 */
const calcBackoffDelay = (attempt) => {
    const base = Math.min(INITIAL_RETRY_MS * Math.pow(2, attempt), MAX_RETRY_MS);
    // Jitter ±25% para evitar thundering herd
    const jitter = base * 0.25 * (Math.random() * 2 - 1);
    return Math.round(base + jitter);
};

/**
 * Errores transitorios de capacidad que deben reintentarse (no aprobar RLHF con deltaQ=0).
 * @param {Error} err
 * @returns {boolean}
 */
const isTransientCapacityError = (err) => {
    if (!err) return false;
    const code = String(err.code || '').toUpperCase();
    if (['SYSTEM_CRITICAL_DEFERRED', 'EMBEDDING_QUEUE_TIMEOUT'].includes(code)) return true;
    const status = Number(err.statusCode || err.status || 0);
    if (status === 429 || status === 503) return true;
    const msg = String(err.message || '').toLowerCase();
    return msg.includes('429') || msg.includes('503') || msg.includes('capacity') || msg.includes('queue timeout');
};

/** @type {Map<string, Function>} */
const handlers = new Map();

const scheduler = new AdaptivePollScheduler({
    minIntervalMs: MIN_POLL_INTERVAL_MS,
    maxIntervalMs: MAX_POLL_INTERVAL_MS,
});
let lockReconcileTimer = null;
let started = false;
let processing = false;
let paused = false;
let _inFlightPromise = null;

/**
 * Registra un handler para un tipo de trabajo.
 * @param {string} type
 * @param {(payload: Object, jobId: string) => Promise<any>} fn
 */
const registerHandler = (type, fn) => {
    handlers.set(type, fn);
};

/**
 * Claim atómico de un trabajo pendiente usando UPDATE ... RETURNING.
 * Esto actúa como SKIP LOCKED en Postgres: cada worker claim jobs que no
 * estén locked o cuyo lock haya expirado (worker crasheado).
 *
 * @returns {Promise<Object|null>} El job claimado o null si no hay trabajo
 */
const claimNextJob = async () => {
    const now = new Date().toISOString();
    const lockUntil = new Date(Date.now() + LOCK_TTL_MS).toISOString();

    // Usar una función RPC inline para UPDATE atómico con subquery
    // El patrón: UPDATE fila que cumpla condición → SET locked → RETURNING
    // Esto es equivalente a SELECT ... FOR UPDATE SKIP LOCKED
    const { data, error } = await supabase.rpc('claim_job_atomic', {
        p_instance_id: INSTANCE_ID,
        p_lock_until: lockUntil,
        p_now: now
    });

    if (error && error.message.includes('function "claim_job_atomic" does not exist')) {
        // Fallback: no tenemos la RPC — usar UPDATE directa con límite
        return await claimNextJobFallback(now, lockUntil);
    }

    if (error) {
        logger.warn({ err: error }, '[JobQueue] RPC claim error');
        return null;
    }

    // PostgREST serializa una función RETURNS SETOF como JSON array — incluso
    // cuando devuelve una sola fila — y como array vacío cuando no hay filas.
    // Se normaliza a "una fila o nada" para que el worker reciba el objeto job
    // directamente (tanto aquí como en el fallback, que usa .single()).
    if (Array.isArray(data)) {
        return data[0] || null;
    }
    return data || null;
};

/**
 * Fallback sin RPC: usa UPDATE directo con subquery.
 * No es 100% SKIP LOCKED pero previene la mayoría de colisiones.
 */
const claimNextJobFallback = async (now, lockUntil) => {
    // Primero: tomar un ID de trabajo disponible
    const { data: candidates, error: selectError } = await supabase
        .from('job_queue')
        .select('id')
        .eq('status', 'created')
        .or(`locked_until.is.null,locked_until.lt.${now}`)
        .order('created_at', { ascending: true })
        .limit(1);

    if (selectError || !candidates || candidates.length === 0) return null;

    const jobId = candidates[0].id;

    // Segundo: actualizar atómicamente solo si sigue disponible
    const { data: updated, error: updateError } = await supabase
        .from('job_queue')
        .update({
            status: 'processing',
            locked_by: INSTANCE_ID,
            locked_until: lockUntil,
            started_at: now
        })
        .eq('id', jobId)
        .eq('status', 'created')
        .select('*')
        .single();

    if (updateError || !updated) {
        // Otro worker lo claimó primero — no hay problema
        return null;
    }

    return updated;
};

/**
 * Auto-reconcilia trabajos que quedaron trabados en 'processing' con lock expirado
 * de forma atómica en PostgreSQL (`reconcile_expired_job_locks_atomic`).
 * Corre en un timer independiente (60 s) para no acoplarse al ciclo de claim.
 */
const reconcileExpiredLocks = async () => {
    const { data, error } = await supabase.rpc('reconcile_expired_job_locks_atomic', {
        p_max_retries: MAX_RETRIES,
    });

    if (error) {
        logger.warn(
            { err: error.message || error, instanceId: INSTANCE_ID },
            '[JobQueue] Error en RPC reconcile_expired_job_locks_atomic'
        );
        return null;
    }

    if (data && (data.requeued > 0 || data.failed > 0)) {
        logger.info(
            { result: data, instanceId: INSTANCE_ID },
            '[JobQueue] Locks expirados reconciliados atómicamente'
        );
    }

    return data || null;
};

/**
 * Tick de polling: reclama y procesa un único job.
 * @returns {Promise<boolean>} `true` si hubo trabajo (drena de inmediato), `false` si no.
 */
const pollTick = async () => {
    if (processing || paused) return false;
    processing = true;

    let resolveInFlight;
    _inFlightPromise = new Promise((resolve) => {
        resolveInFlight = resolve;
    });

    try {
        const job = await claimNextJob();
        if (job) {
            await processJob(job);
            return true;
        }
        return false;
    } catch (err) {
        logger.error({ err }, '[JobQueue] Unexpected error during poll');
        return false;
    } finally {
        processing = false;
        resolveInFlight();
        _inFlightPromise = null;
    }
};

/**
 * Inicia el worker de polling interno.
 * Busca jobs disponibles usando claim atómico y los procesa secuencialmente.
 */
const start = () => {
    if (started) return;
    started = true;
    logger.info(
        { minPollIntervalMs: MIN_POLL_INTERVAL_MS, maxPollIntervalMs: MAX_POLL_INTERVAL_MS, instanceId: INSTANCE_ID },
        '[JobQueue] Worker iniciado'
    );

    scheduler.start(pollTick);

    lockReconcileTimer = setInterval(() => {
        reconcileExpiredLocks().catch((err) => {
            logger.warn({ err: err.message }, '[JobQueue] Error reconciliando locks expirados');
        });
    }, LOCK_RECONCILE_INTERVAL_MS);
    if (lockReconcileTimer.unref) lockReconcileTimer.unref();
};

/**
 * Procesa un job individual.
 * @param {Object} job
 */
const processJob = async (job) => {
    const handler = handlers.get(job.type);
    if (!handler) {
        logger.warn({ jobType: job.type, jobId: job.id }, '[JobQueue] No handler for type');
        const { error: noHandlerErr } = await supabase
            .from('job_queue')
            .update({ status: 'failed', error: `No handler registered for type ${job.type}`, completed_at: new Date() })
            .eq('id', job.id)
            .eq('locked_by', INSTANCE_ID);
        if (noHandlerErr) {
            logger.warn({ jobId: job.id, err: noHandlerErr.message || noHandlerErr }, '[JobQueue] Error marcando job sin handler como failed');
        }
        return;
    }

    logger.info({ jobId: job.id, jobType: job.type }, '[JobQueue] Processing job');

    try {
        let output;
        const heartbeatTimer = setInterval(async () => {
            try {
                const extendedUntil = new Date(Date.now() + LOCK_TTL_MS).toISOString();
                const { error: hbErr } = await supabase
                    .from('job_queue')
                    .update({ locked_until: extendedUntil })
                    .eq('id', job.id)
                    .eq('locked_by', INSTANCE_ID);
                if (hbErr) {
                    logger.warn({ jobId: job.id, err: hbErr.message || hbErr }, '[JobQueue] Heartbeat update error');
                }
            } catch (hbEx) {
                logger.warn({ jobId: job.id, err: hbEx.message }, '[JobQueue] Heartbeat exception');
            }
        }, HEARTBEAT_INTERVAL_MS);
        heartbeatTimer.unref?.();

        try {
            output = await handler(job.payload, job.id);
        } finally {
            clearInterval(heartbeatTimer);
        }

        const completeQuery = supabase
            .from('job_queue')
            .update({
                status: 'completed',
                output: output || {},
                progress: 1.0,
                completed_at: new Date(),
                locked_by: null,
                locked_until: null
            })
            .eq('id', job.id)
            .eq('locked_by', INSTANCE_ID);

        const { data: completedRows, error: completeError } = typeof completeQuery.select === 'function'
            ? await completeQuery.select('id')
            : await completeQuery;

        if (completeError) {
            logger.warn({ jobId: job.id, err: completeError.message || completeError }, '[JobQueue] Error actualizando job a completed');
        } else if (Array.isArray(completedRows) && completedRows.length === 0) {
            logger.warn({ jobId: job.id, instanceId: INSTANCE_ID }, '[JobQueue] Lock perdido (fencing); transición a completed omitida');
        } else {
            logger.info({ jobId: job.id }, '[JobQueue] Job completed');
        }
    } catch (err) {
        logger.error({ jobId: job.id, err }, '[JobQueue] Job failed');

        // D8: Backoff exponencial — reintentar si no se alcanzó MAX_RETRIES
        const retryCount = (job.retry_count || 0) + 1;
        if (retryCount <= MAX_RETRIES) {
            const delayMs = calcBackoffDelay(retryCount - 1);
            logger.warn({ jobId: job.id, retryCount, delayMs }, '[JobQueue] Job scheduling retry');
            // Persistir el deadline del reintento en el scheduler para no drenar en vacío
            // antes de que `next_retry_at` sea alcanzable (claim_job_atomic lo respeta en BD).
            scheduler.setNextDeadline(Date.now() + delayMs);
            const nextRetryAt = new Date(Date.now() + delayMs).toISOString();
            const retryQuery = supabase
                .from('job_queue')
                .update({
                    status: 'created', // Vuelve a la cola
                    error: err.message,
                    retry_count: retryCount,
                    // next_retry_at se respeta en claimNextJob si la columna existe
                    // (la migración M1 la agrega; si no existe, se ignora sin error)
                    next_retry_at: nextRetryAt,
                    locked_by: null,
                    locked_until: null
                })
                .eq('id', job.id)
                .eq('locked_by', INSTANCE_ID);

            const { data: retryRows, error: retryError } = typeof retryQuery.select === 'function'
                ? await retryQuery.select('id')
                : await retryQuery;

            if (retryError) {
                logger.warn({ jobId: job.id, err: retryError.message || retryError }, '[JobQueue] Error reprogramando reintento');
            } else if (Array.isArray(retryRows) && retryRows.length === 0) {
                logger.warn({ jobId: job.id, instanceId: INSTANCE_ID }, '[JobQueue] Lock perdido (fencing); reprogramación omitida');
            }
        } else {
            // Se agotaron los reintentos — marcar como failed definitivo
            logger.error({ jobId: job.id, retryCount: retryCount - 1, maxRetries: MAX_RETRIES }, '[JobQueue] Job agotó reintentos');
            const failQuery = supabase
                .from('job_queue')
                .update({
                    status: 'failed',
                    error: `[Reintento ${retryCount - 1}/${MAX_RETRIES}] ${err.message}`,
                    retry_count: retryCount - 1,
                    completed_at: new Date(),
                    locked_by: null,
                    locked_until: null
                })
                .eq('id', job.id)
                .eq('locked_by', INSTANCE_ID);

            const { data: failedRows, error: failError } = typeof failQuery.select === 'function'
                ? await failQuery.select('id')
                : await failQuery;

            if (failError) {
                logger.warn({ jobId: job.id, err: failError.message || failError }, '[JobQueue] Error marcando job como failed');
            } else if (Array.isArray(failedRows) && failedRows.length === 0) {
                logger.warn({ jobId: job.id, instanceId: INSTANCE_ID }, '[JobQueue] Lock perdido (fencing); transición a failed omitida');
            }
        }
    }
};

/**
 * Encola un nuevo trabajo.
 * @param {string} type
 * @param {Object} payload
 * @param {string|null} [idempotencyKey=null]
 * @returns {Promise<string>} jobId
 */
const enqueue = async (type, payload = {}, idempotencyKey = null) => {
    const enrichedPayload = idempotencyKey && payload && !payload.idempotencyKey
        ? { ...payload, idempotencyKey }
        : payload;

    const { data, error } = await supabase
        .from('job_queue')
        .insert({
            type,
            payload: enrichedPayload,
            status: 'created',
            rag_id: enrichedPayload?.ragId
        })
        .select('id')
        .single();

    if (error) throw error;
    logger.info({ jobId: data.id, jobType: type, idempotencyKey: idempotencyKey || undefined }, '[JobQueue] Enqueued job');
    // Wake-on-enqueue: despierta el poll local para latencia ~0 ms en proceso único.
    scheduler.wake();
    return data.id;
};

/**
 * Obtiene el estado de un trabajo.
 * @param {string} jobId
 * @returns {Promise<Object|null>}
 */
const getJobStatus = async (jobId) => {
    const { data, error } = await supabase
        .from('job_queue')
        .select('*')
        .eq('id', jobId)
        .single();

    if (error) return null;
    return data;
};

/**
 * Pausa nuevos claims en caliente sin interrumpir el job actualmente en ejecución.
 * Los trabajos pendientes permanecen seguros en PostgreSQL (`job_queue`).
 */
const pause = () => {
    if (!paused) {
        paused = true;
        scheduler.pause();
        logger.warn({ instanceId: INSTANCE_ID, processing }, '[JobQueue] Worker pausado en caliente por SystemHealthGovernor');
    }
};

/**
 * Reanuda el claim de nuevos jobs pendientes tras recuperación del sistema.
 */
const resume = () => {
    if (paused) {
        paused = false;
        scheduler.resume();
        logger.info({ instanceId: INSTANCE_ID }, '[JobQueue] Worker reanudado tras recuperación');
    }
};

const isPaused = () => paused;
const isProcessing = () => processing;

/**
 * Detiene el worker gracefulmente.
 */
const stop = () => {
    started = false;
    paused = false;
    scheduler.stop();
    if (lockReconcileTimer) {
        clearInterval(lockReconcileTimer);
        lockReconcileTimer = null;
    }
    logger.info('[JobQueue] Worker detenido');
};

/**
 * Detiene nuevos claims y espera a que el job actualmente en vuelo termine o venza `timeoutMs`.
 * @param {number} [timeoutMs=15000]
 * @returns {Promise<{ drained: boolean, timedOut: boolean }>}
 */
const drain = async (timeoutMs = 15000) => {
    stop();
    if (!_inFlightPromise && !processing) {
        return { drained: true, timedOut: false };
    }

    const inFlight = _inFlightPromise;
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
            while (processing && Date.now() < deadline) {
                await new Promise((resolve) => {
                    timer = setTimeout(resolve, 25);
                    if (typeof timer.unref === 'function') timer.unref();
                });
            }
            timedOut = processing;
        }

        if (timedOut) {
            logger.warn({ timeoutMs, instanceId: INSTANCE_ID }, '[JobQueue] drain() alcanzó timeout con trabajo aún en vuelo');
        } else {
            logger.info({ instanceId: INSTANCE_ID }, '[JobQueue] drain() completado limpiamente');
        }

        return { drained: !timedOut, timedOut };
    } finally {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
    }
};

// ─── Handlers ───────────────────────────────────────────────────

registerHandler('ingest-file', async (payload) => {
    const { ragId, fileSourceIds } = payload;

    const RagCrudService = require('./RagCrudService');
    const IngestionPipelineService = require('./IngestionPipelineService');

    // 1. Resolver los IDs de las fuentes a procesar
    let targetIds = fileSourceIds;
    if (!targetIds && payload.filesToIngest && Array.isArray(payload.filesToIngest)) {
        targetIds = payload.filesToIngest.map(f => f.id);
    }

    // 2. Obtener las fuentes de datos (static_file) de Supabase
    let sources = [];
    if (targetIds && Array.isArray(targetIds) && targetIds.length > 0) {
        const cleanIds = targetIds.filter(id => typeof id === 'string' && id.trim().length > 0);
        if (cleanIds.length > 0) {
            let query = supabase.from('data_sources').select('*').eq('rag_id', ragId);
            if (typeof query.or === 'function') {
                query = query.or(`id.in.(${cleanIds.join(',')}),source_id.in.(${cleanIds.join(',')})`);
            } else {
                query = query.in('id', cleanIds);
            }
            const { data, error } = await query;
            if (error) throw error;
            sources = data || [];
            if (sources.length === 0) {
                const { data: altData } = await supabase.from('data_sources').select('*').eq('rag_id', ragId).in('source_id', cleanIds);
                if (altData && altData.length > 0) sources = altData;
            }
        }
    }

    if (sources.length === 0) {
        const { data, error } = await supabase
            .from('data_sources')
            .select('*')
            .eq('rag_id', ragId)
            .eq('type', 'static_file')
            .in('status', ['pending', 'failed']);
        if (error) throw error;
        sources = data || [];
    }

    if (sources.length === 0) {
        return { ragId, status: 'online', filesIngested: 0 };
    }

    // 3. Resolver la configuración técnica del vector store
    const ragTechConfig = await RagCrudService.getRagNeo4jConfig(ragId);
    if (!ragTechConfig) {
        throw new Error(`Configuración técnica no encontrada para RAG: ${ragId}`);
    }
    const dbEngine = ragTechConfig.dbEngine || 'Neo4j';
    const neo4jConfig = ragTechConfig.neo4jConfig || null;
    const pineconeCreds = ragTechConfig.pineconeCreds || null;

    if (dbEngine === 'Neo4j' && !neo4jConfig) {
        throw new Error(`Configuración de Neo4j no encontrada o incompleta para RAG: ${ragId}`);
    }
    if (dbEngine === 'Pinecone' && !pineconeCreds) {
        throw new Error(`Configuración de Pinecone no encontrada o incompleta para RAG: ${ragId}`);
    }

    let filesIngestedCount = 0;
    let hasErrors = false;
    const errorMessages = [];

    for (const file of sources) {
        try {
            // Actualizar estado a 'ingesting'
            await supabase
                .from('data_sources')
                .update({ status: 'ingesting', error: null })
                .eq('id', file.id);

            logger.info({ fileId: file.id, fileName: file.name, fileUrl: file.url }, '[JobQueueService] Ingesting file item');

            const fileContent = file.content || (Array.isArray(payload.filesToIngest) ? (
                payload.filesToIngest.find(f => 
                    f.id === file.id || 
                    (file.source_id && f.id === file.source_id) || 
                    (file.source_id && f.sourceId === file.source_id) || 
                    f.name === file.name || 
                    f.url === file.url ||
                    f.name === file.url ||
                    f.url === file.name
                )?.content
            ) : null) || null;

            // Ingerir el archivo usando IngestionPipelineService
            await IngestionPipelineService.ingestFile({
                ragId: ragId,
                sourceId: file.id,
                sourceName: file.name || 'Archivo Estático',
                sourceDesc: file.description || '',
                filePath: file.url,
                content: fileContent,
                concepts: file.concepts || '',
                neo4jConfig,
                dbEngine,
                pineconeCreds
            });

            // Actualizar estado a 'completed'
            await supabase
                .from('data_sources')
                .update({ status: 'completed' })
                .eq('id', file.id);

            filesIngestedCount++;
        } catch (err) {
            logger.error({ fileId: file.id, fileName: file.name || 'Sin nombre', ragId, err: err.message }, '[JobQueueService] Falló ingesta de fuente');
            hasErrors = true;
            errorMessages.push(`Fuente "${file.name || file.id}": ${err.message}`);

            // Actualizar estado a 'failed' con mensaje de error
            await supabase
                .from('data_sources')
                .update({ status: 'failed', error: err.message })
                .eq('id', file.id);
        }
    }

    if (hasErrors) {
        // También marcamos el nodo RAG como degraded en caso de fallo crítico
        await supabase
            .from('rag_nodes')
            .update({ status: 'degraded' })
            .eq('id', ragId);
        
        throw new Error(`Error al ingerir algunas fuentes: ${errorMessages.join('; ')}`);
    }

    // Si todo va bien, asegurar que el RAG node está online
    await supabase
        .from('rag_nodes')
        .update({ status: 'online' })
        .eq('id', ragId);

    return { ragId, status: 'online', filesIngested: filesIngestedCount };
});

registerHandler('evaluate-ragas', async (payload) => {
    const { ragId, opts } = payload;

    const BenchmarkRepository = require('../repositories/BenchmarkRepository');
    const benchmark = await BenchmarkRepository.getBenchmarkByRagId(ragId);
    if (!benchmark) {
        throw new Error(`No se pudo iniciar evaluación: Benchmark no encontrado para RAG ${ragId}.`);
    }

    // Require lazy para evitar dependencia circular (control_EvaluarRagasPodarGrafo importa JobQueueService)
    const { control_EvaluarRagasPodarGrafo } = require('../controls/control_EvaluarRagasPodarGrafo');
    // Delega a StandardRagasEvaluator + PruningSuggestionObserver (que encola prune-after-eval con evaluationResultId)
    const result = await control_EvaluarRagasPodarGrafo.procesarEvaluacionWorker(
        ragId,
        null,
        opts,
        benchmark,
        { enqueueJob: enqueue }
    );

    // Epsilon tolerance (B8): métricas con |ΔQ| < 0.02 se tratan como 0.0
    const EPSILON_DELTA_Q = 0.02;
    const rawDelta = result?.deltaQ || 0.0;
    const deltaQ = Math.abs(rawDelta) < EPSILON_DELTA_Q ? 0.0 : rawDelta;

    return {
        metrics: result.metrics,
        deltaQ,
        evaluatedAt: result.evaluatedAt,
        details: result.details
    };
});

registerHandler('prune-after-eval', async (payload) => {
    const { ragId, usageTracker, evaluationResultId = null } = payload;

    const GraphPruningService = require('./GraphPruningService');
    let pruningResult = null;
    try {
        // Resuelve credenciales de forma interna y segura vía ragId (F4/F5)
        pruningResult = await GraphPruningService.pruneUnusedDataNodes(
            ragId, usageTracker, { dryRun: true, evaluationResultId }
        );
    } catch (pruneErr) {
        logger.warn({ pruneErr, ragId }, '[JobQueue] Error en poda post-evaluación (no crítico)');
        return { pruningResult: null, pruningError: pruneErr.message };
    }

    return { pruningResult };
});

/**
 * Handler para ingesta de contribuciones RLHF en Neo4j.
 * Reemplaza el patrón fire-and-forget inseguro.
 * Resuelve credenciales internamente desde rag_configs (F2/F4/F5).
 */
registerHandler('ingest-contribution', async (payload) => {
    const { ragId, contributorId, contributorName, content, contributionId, campaignId } = payload;

    const ctx = await RagExecutionContext.load(ragId, { required: true });
    const { dbEngine, storeCredentials } = ctx;
    const neo4jConfig = dbEngine === 'Neo4j' ? storeCredentials : null;
    const pineconeCreds = dbEngine === 'Pinecone' ? storeCredentials : null;

    const IngestionPipelineService = require('./IngestionPipelineService');
    const result = await IngestionPipelineService.ingestContribution({
        ragId,
        contributorId,
        contributorName,
        contributionId,
        content,
        neo4jConfig,
        dbEngine,
        pineconeCreds
    });

    // 2. Evaluación RAGAS (evaluateNode resuelve inferenceKey + judgeKey + judgeProvider + embeddings en runtime)
    const BenchmarkRepository = require('../repositories/BenchmarkRepository');
    const benchmark = await BenchmarkRepository.getBenchmarkByRagId(ragId);
    if (!benchmark) {
        throw new Error(`No se pudo evaluar contribución: Benchmark no encontrado para RAG ${ragId}.`);
    }

    const RagasEvaluationService = require('./RagasEvaluationService');
    const EvaluationRepository = require('../repositories/EvaluationRepository');

    let evaluationModelId = ctx.config?.reference_model_id || null;
    if (!evaluationModelId) {
        const models = await EvaluationRepository.findModelsByRag(ragId);
        evaluationModelId = models?.[0]?.id ?? null;
    }

    const evalOpts = {
        topK: ctx.rag?.top_k || 5,
        ...(evaluationModelId ? { evaluationModelId } : {}),
    };

    let evalResult = null;
    let deltaQ = 0.0;
    try {
        evalResult = await RagasEvaluationService.evaluateAndPersist(ragId, neo4jConfig, evalOpts, benchmark);
        const EPSILON_DELTA_Q = 0.02;
        const rawDelta = evalResult.deltaQ || 0.0;
        deltaQ = Math.abs(rawDelta) < EPSILON_DELTA_Q ? 0.0 : rawDelta;
    } catch (evalErr) {
        // Fase 1.2: re-lanzar errores transitorios de capacidad para NO aprobar la
        // contribución RLHF con deltaQ=0.0 permanente (se reintenta el job).
        if (isTransientCapacityError(evalErr)) {
            throw evalErr;
        }
        logger.warn({ evalErr, ragId, contributionId }, '[JobQueue] Error en la evaluación RAGAS de la contribución');
    }

    // 3. Despachar a orquestador de contribución (Problema #3 — compatible con firma actual)
    const ContributionOrchestrator = require('./ContributionOrchestrator');
    await ContributionOrchestrator.processNewMetrics({
        contributionId,
        userId: contributorId,
        campaignId,
        deltaQ,
        newGlobalMetrics: evalResult ? evalResult.metrics : null,
        evaluationModelId, // ← nuevo campo añadido al objeto existente
    });

    return {
        sourceId: result.sourceId,
        nodesCreated: result.nodesCreated,
        midMappingUpdated: result.midMappingUpdated,
        deltaQ: deltaQ
    };
});

/**
 * Handler para re-evaluación de campañas expiradas (FASE 3 — asincronía).
 * Resuelve neo4jConfig, benchmark y evalOpts con el mismo patrón que
 * ingest-contribution (Issue #3), captura evaluationResultId y actualiza
 * campaigns.final_evaluation_id antes de liquidar la campaña.
 * El payload del job incluye: { campaignId, ragId }
 */
registerHandler('reevaluate-campaign', async (payload) => {
    const { campaignId, ragId } = payload;

    const BenchmarkRepository = require('../repositories/BenchmarkRepository');
    const EvaluationRepository = require('../repositories/EvaluationRepository');
    const RagasEvaluationService = require('./RagasEvaluationService');
    const CampaignService = require('./CampaignService');

    // 1. Resolver contexto unificado multi-tenant vía RagExecutionContext
    const ctx = await RagExecutionContext.load(ragId, { required: true });
    const { dbEngine, storeCredentials } = ctx;
    const neo4jConfig = dbEngine === 'Neo4j' ? storeCredentials : null;

    // 2. Resolver benchmark
    const benchmark = await BenchmarkRepository.getBenchmarkByRagId(ragId);
    if (!benchmark) {
        throw new Error(`No se pudo reevaluar campaña: Benchmark no encontrado para RAG ${ragId}.`);
    }

    // 3. Resolver evaluationModelId desde RagExecutionContext (0 queries extra, R1/M5)
    let evaluationModelId = ctx.config?.reference_model_id || null;
    if (!evaluationModelId) {
        const models = await EvaluationRepository.findModelsByRag(ragId);
        evaluationModelId = models?.[0]?.id ?? null;
    }
    const evalOpts = {
        topK: ctx.rag?.top_k || 5,
        ...(evaluationModelId ? { evaluationModelId } : {}),
    };

    // 5. Evaluar, capturar evaluationResultId y liquidar (Problema #4)
    const evalResult = await RagasEvaluationService.evaluateAndPersist(ragId, neo4jConfig, evalOpts, benchmark);
    const evaluationResultId = evalResult?.evaluationResultId;

    if (evaluationResultId) {
        await supabase.from('campaigns')
            .update({ final_evaluation_id: evaluationResultId })
            .eq('id', campaignId);
    }

    await CampaignService.settleCampaign(campaignId, null);

    return { campaignId, evaluationResultId, deltaQ: evalResult?.deltaQ ?? null };
});

/**
 * Handler para ingesta de fuentes SQL externas.
 * Conecta a la base de datos, extrae tablas, genera embeddings y
 * inserta nodos en Staging (frequency_level=0).
 */
registerHandler('ingest-sql-source', async (payload) => {
    const { ragId, sourceId } = payload;
    let { neo4jConfig, dbEngine, pineconeCreds } = payload;

    const SqlIngestionService = require('./SqlIngestionService');
    try {
        if (!neo4jConfig && !pineconeCreds) {
            const ctx = await RagExecutionContext.load(ragId, { required: true });
            dbEngine = dbEngine || ctx.dbEngine;
            neo4jConfig = dbEngine === 'Neo4j' ? ctx.storeCredentials : null;
            pineconeCreds = dbEngine === 'Pinecone' ? ctx.storeCredentials : null;
        }

        const result = await SqlIngestionService.ingestSource(ragId, sourceId, neo4jConfig, {
            dbEngine: dbEngine || 'Neo4j',
            pineconeCreds: pineconeCreds || null,
        });

        return {
            nodesCreated: result.nodesCreated,
            tablesIngested: result.tablesIngested,
        };
    } catch (err) {
        logger.error({ sourceId, ragId, err }, '[JobQueueService] Falló ingesta de fuente SQL');

        const { data: sqlConfigs } = await supabase
            .from('sql_source_configs')
            .select('id')
            .eq('data_source_id', sourceId)
            .single();
        if (sqlConfigs) {
            await supabase
                .from('sql_source_configs')
                .update({ ingestion_status: 'failed', last_error: err.message })
                .eq('id', sqlConfigs.id);
        }
        await supabase
            .from('data_sources')
            .update({ status: 'failed', error: err.message })
            .eq('id', sourceId);

        throw err;
    }
});

/**
 * Handler para consolidación de nodos SQL staging.
 * Ejecuta reglas de validación estática sobre nodos con frequency_level=0,
 * promueve a frequency_level=1 si pasan o marca frequency_level=-1 (Rejected)
 * y purga los rechazados via GraphPruningService.purgeRejectedStagingNodes.
 */
registerHandler('consolidate-sql-data', async (payload) => {
    const { ragId, sourceId } = payload;
    let { neo4jConfig, dbEngine, pineconeCreds } = payload;

    const SqlIngestionService = require('./SqlIngestionService');
    try {
        if (!neo4jConfig && !pineconeCreds) {
            const ctx = await RagExecutionContext.load(ragId, { required: true });
            dbEngine = dbEngine || ctx.dbEngine;
            neo4jConfig = dbEngine === 'Neo4j' ? ctx.storeCredentials : null;
            pineconeCreds = dbEngine === 'Pinecone' ? ctx.storeCredentials : null;
        }

        const result = await SqlIngestionService.consolidateStagingNodes(neo4jConfig, ragId, {
            dbEngine: dbEngine || 'Neo4j',
            pineconeCreds: pineconeCreds || null,
            sourceId: sourceId || null,
        });

        // Actualizar estado en sql_source_configs y data_sources
        if (result.rejected === 0 && result.promoted > 0) {
            const { data: sqlConfigs } = await supabase
                .from('sql_source_configs')
                .select('id')
                .eq('data_source_id', payload.sourceId)
                .single();
            if (sqlConfigs) {
                await supabase
                    .from('sql_source_configs')
                    .update({ ingestion_status: 'consolidated', last_error: null })
                    .eq('id', sqlConfigs.id);
            }
            await supabase
                .from('data_sources')
                .update({ status: 'completed', error: null })
                .eq('id', payload.sourceId);
        } else if (result.rejected > 0 && result.promoted === 0) {
            const { data: sqlConfigs } = await supabase
                .from('sql_source_configs')
                .select('id')
                .eq('data_source_id', payload.sourceId)
                .single();
            if (sqlConfigs) {
                await supabase
                    .from('sql_source_configs')
                    .update({ ingestion_status: 'rejected', last_error: 'Nodos SQL rechazados por reglas estáticas' })
                    .eq('id', sqlConfigs.id);
            }
            await supabase
                .from('data_sources')
                .update({ status: 'rejected', error: 'Nodos SQL rechazados por reglas estáticas' })
                .eq('id', payload.sourceId);
        }

        return {
            promoted: result.promoted,
            rejected: result.rejected,
            purged: result.purged,
        };
    } catch (err) {
        logger.error({ sourceId, ragId, err }, '[JobQueueService] Falló consolidación de datos SQL');

        const { data: sqlConfigs } = await supabase
            .from('sql_source_configs')
            .select('id')
            .eq('data_source_id', sourceId)
            .single();
        if (sqlConfigs) {
            await supabase
                .from('sql_source_configs')
                .update({ ingestion_status: 'failed', last_error: err.message })
                .eq('id', sqlConfigs.id);
        }
        await supabase
            .from('data_sources')
            .update({ status: 'failed', error: err.message })
            .eq('id', sourceId);

        throw err;
    }
});

// Handlers modulares extraídos a `workers/handlers/` (D21):
//   - mcp-payout, utility-judge, utility-consolidate, utility-autovalidate,
//   - mcp-vote-recalc, capture-funnel, expansion-reward, rotate-encryption-keys
registerExtractedHandlers(registerHandler);

module.exports = {
    registerHandler,
    start,
    stop,
    drain,
    pause,
    resume,
    isPaused,
    isProcessing,
    enqueue,
    getJobStatus,
    claimNextJob,
    processJob,
    reconcileExpiredLocks,
    INSTANCE_ID,
    HEARTBEAT_INTERVAL_MS,
    __getHandler: (type) => handlers.get(type)
};
