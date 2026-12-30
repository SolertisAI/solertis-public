'use strict';

/**
 * @file edgeOnnxEngine.js
 * @description Motor local ONNX Edge AI (feature-extraction) con cola de prioridad,
 * deduplicación single-flight, formateo de prefijos E5 y gestión de ciclo de vida
 * con TTL y protección de carrera `inFlight` antes de `dispose()`.
 *
 * Extraído de `services/LLMHelper.js` (D21 — fachada compatible hacia atrás).
 */

const nodeCrypto = require('crypto');
const logger = require('../../lib/logger');
const registry = require('../../config/modelRegistry');

// Cache singleton de entradas para pipelines de feature-extraction Edge AI en Node.js
// Estructura: { promise, timer, inFlight, disposePending, disposed }
const pipelineCache = {};
const DEFAULT_EDGE_AI_PIPELINE_TTL_MS = 300000;

const EDGE_HF_MODEL_MAP = {
    'edge-multilingual-e5-small': 'Xenova/multilingual-e5-small',
    // Fase 1 (modelo Edge único): los modelos de distinta dimensión (768d) quedan retirados.
    'edge-bge-small-en-v1.5': 'Xenova/bge-small-en-v1.5',
    'edge-nomic-embed-text-v1.5': 'nomic-ai/nomic-embed-text-v1.5',
};

// ── Cola de prioridad ONNX (concurrencia 1) — Fase 1.2 ──────────────────────
// Serializa SOLO el dispatch `edge-ai` (nunca proveedores HTTP BYOK). Tres niveles:
//   'query' > 'ingest' > 'cron'.
const EDGE_EMBEDDING_PRIORITY = { query: 0, ingest: 1, cron: 2 };
const EDGE_QUEUE_TIMEOUT_MS = { query: 15000, ingest: 120000, cron: 120000 };

// Single-flight dedup: clave (modelo:role:sha256(texto)) → promise compartido.
// La clave solo se elimina al asentarse el cómputo real (o si todos los waiters
// cancelan antes de iniciar).
const inFlightEmbeddings = new Map();
const edgeQueue = [];
let edgeQueueRunning = false;

function resolveEdgeModelName(requestedModel) {
    const raw = String(requestedModel || 'edge-multilingual-e5-small');

    // Fase 1.1: único modelo Edge soportado es `multilingual-e5-small` (384d).
    // Rechazar modelos retirados (bge/nomic) o de dimensión distinta (768d) con
    // error explícito, en vez de redirigirlos silenciosamente a 384d.
    const cfg = registry.getModelConfig('edge-ai', raw) || registry.getModelConfig(registry.findProviderByModel(raw), raw);

    if (cfg && cfg.removed) {
        const err = new Error(`Modelo Edge AI retirado no soportado: ${raw}. Usa edge-multilingual-e5-small (384d).`);
        err.code = 'EDGE_MODEL_REMOVED';
        err.statusCode = 400;
        throw err;
    }

    if (cfg && cfg.defaultDimensions && Number(cfg.defaultDimensions) !== 384) {
        const err = new Error(`Modelo Edge AI de dimensión no soportada (${cfg.defaultDimensions}d): ${raw}. Usa edge-multilingual-e5-small (384d).`);
        err.code = 'EDGE_MODEL_REMOVED';
        err.statusCode = 400;
        throw err;
    }

    return EDGE_HF_MODEL_MAP['edge-multilingual-e5-small'];
}

function edgeEmbeddingPriority(priority) {
    return Object.prototype.hasOwnProperty.call(EDGE_EMBEDDING_PRIORITY, priority)
        ? EDGE_EMBEDDING_PRIORITY[priority]
        : EDGE_EMBEDDING_PRIORITY.cron;
}

function isSystemCritical() {
    try {
        const { systemHealthGovernor } = require('../monitoring/SystemHealthGovernor');
        return Boolean(systemHealthGovernor && typeof systemHealthGovernor.getStateName === 'function'
            && systemHealthGovernor.getStateName() === 'CRITICAL');
    } catch (_) {
        return false;
    }
}

function edgeEmbeddingKey(modelName, text, role = null) {
    const cleanRole = role ? String(role) : '';
    const hash = nodeCrypto.createHash('sha256').update(`${cleanRole}\0${String(text ?? '')}`).digest('hex').slice(0, 32);
    return `${modelName}:${cleanRole}:${hash}`;
}

function formatEdgeEmbeddingInput(text, modelName, role = null) {
    const clean = String(text ?? '').trim();
    const prefixesEnabled = process.env.EDGE_AI_E5_PREFIXES_ENABLED === 'true';
    if (
        prefixesEnabled &&
        /e5/i.test(String(modelName || '')) &&
        (role === 'query' || role === 'passage')
    ) {
        if (/^(query|passage):\s+/i.test(clean)) {
            return clean;
        }
        return `${role}: ${clean}`;
    }
    return clean;
}

function getEdgePipelineTtlMs() {
    const parsed = Number(process.env.EDGE_AI_PIPELINE_TTL_MS);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_EDGE_AI_PIPELINE_TTL_MS;
}

async function disposeEdgePipelineEntry(entry, modelName) {
    if (!entry || entry.disposed) return;
    entry.disposed = true;
    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
    try {
        const extractor = await entry.promise;
        if (extractor && typeof extractor.dispose === 'function') {
            await extractor.dispose();
        }
    } catch (err) {
        logger.warn({ err: err?.message, modelName }, '[LLMHelper] Error liberando pipeline Edge AI ONNX');
    }
}

function scheduleEdgePipelineTtl(modelName, entry) {
    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
    const ttlMs = getEdgePipelineTtlMs();
    const timer = setTimeout(() => {
        entry.timer = null;
        entry.disposePending = true;
        if (pipelineCache[modelName] === entry) {
            delete pipelineCache[modelName];
        }
        if (entry.inFlight === 0 && !entry.disposed) {
            void disposeEdgePipelineEntry(entry, modelName);
        }
    }, ttlMs);
    timer.unref?.();
    entry.timer = timer;
}

async function acquireEdgePipeline(modelName) {
    let entry = pipelineCache[modelName];
    if (!entry) {
        entry = {
            promise: null,
            timer: null,
            inFlight: 0,
            disposePending: false,
            disposed: false,
        };
        const threads = Math.max(1, Number(process.env.EDGE_AI_ONNX_THREADS || 1));
        entry.promise = (async () => {
            const { pipeline } = require('@huggingface/transformers');
            return pipeline('feature-extraction', modelName, {
                dtype: 'q8',
                session_options: {
                    intraOpNumThreads: threads,
                    interOpNumThreads: 1,
                },
            });
        })();
        entry.promise.catch(() => {
            if (pipelineCache[modelName] === entry) {
                delete pipelineCache[modelName];
            }
            if (entry.timer) {
                clearTimeout(entry.timer);
                entry.timer = null;
            }
        });
        pipelineCache[modelName] = entry;
    }

    // Incrementar inFlight sincrónicamente ANTES de await entry.promise para cerrar ventana de carrera
    entry.inFlight += 1;
    scheduleEdgePipelineTtl(modelName, entry);

    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        entry.inFlight = Math.max(0, entry.inFlight - 1);
        if (entry.disposePending && entry.inFlight === 0 && !entry.disposed) {
            void disposeEdgePipelineEntry(entry, modelName);
        } else if (!entry.disposePending && !entry.disposed && pipelineCache[modelName] === entry) {
            scheduleEdgePipelineTtl(modelName, entry);
        }
    };

    try {
        const extractor = await entry.promise;
        return { extractor, release };
    } catch (err) {
        release();
        throw err;
    }
}

async function releaseEdgePipelines() {
    const entries = Object.entries(pipelineCache);
    const disposePromises = [];
    for (const [modelName, entry] of entries) {
        if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
        }
        entry.disposePending = true;
        if (pipelineCache[modelName] === entry) {
            delete pipelineCache[modelName];
        }
        if (entry.inFlight === 0 && !entry.disposed) {
            disposePromises.push(disposeEdgePipelineEntry(entry, modelName));
        }
    }
    if (disposePromises.length > 0) {
        await Promise.allSettled(disposePromises);
    }
}

async function computeEdgeEmbeddingOnce(text, opts) {
    const requestedModel = opts?.model || 'edge-multilingual-e5-small';
    const modelName = resolveEdgeModelName(requestedModel);
    let release = null;
    try {
        const acquired = await acquireEdgePipeline(modelName);
        release = acquired.release;
        const formattedInput = formatEdgeEmbeddingInput(text, modelName, opts?.role || null);
        const output = await acquired.extractor(formattedInput, { pooling: 'mean', normalize: true });
        return Array.from(output.data, (v) => Number(v));
    } finally {
        if (release) release();
    }
}

function drainEdgeQueue() {
    if (edgeQueueRunning) return;
    edgeQueueRunning = true;
    (async () => {
        try {
            while (edgeQueue.length > 0) {
                edgeQueue.sort((a, b) => a.priority - b.priority);
                const item = edgeQueue.shift();
                if (item.started || item.cancelled) continue;
                item.started = true;
                try {
                    const result = await computeEdgeEmbeddingOnce(item.text, item.opts);
                    item.settleSuccess(result);
                } catch (err) {
                    item.settleError(err);
                }
            }
        } finally {
            edgeQueueRunning = false;
            if (edgeQueue.length > 0) {
                drainEdgeQueue();
            }
        }
    })();
}

function attachEdgeWaiter(item, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;

        const cleanup = () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            if (signal && onAbort) {
                signal.removeEventListener('abort', onAbort);
            }
        };

        const waiter = {
            resolve: (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(val);
            },
            reject: (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            },
        };

        const detachWaiter = (err) => {
            if (settled) return;
            settled = true;
            cleanup();
            item.waiters.delete(waiter);
            if (!item.started && item.waiters.size === 0) {
                item.cancelled = true;
                const idx = edgeQueue.indexOf(item);
                if (idx >= 0) edgeQueue.splice(idx, 1);
                if (inFlightEmbeddings.get(item.key) === item) {
                    inFlightEmbeddings.delete(item.key);
                }
            }
            reject(err);
        };

        const onAbort = signal
            ? () => {
                const err = new Error('Solicitud de embedding cancelada por AbortSignal.');
                err.code = 'EMBEDDING_ABORTED';
                err.statusCode = 499;
                detachWaiter(err);
            }
            : null;

        if (signal?.aborted) {
            onAbort();
            return;
        }
        if (signal && onAbort) {
            signal.addEventListener('abort', onAbort, { once: true });
        }

        if (timeoutMs > 0) {
            timer = setTimeout(() => {
                const err = new Error('La cola de embeddings Edge AI está saturada. Intente de nuevo más tarde.');
                err.code = 'EMBEDDING_QUEUE_TIMEOUT';
                err.statusCode = 503;
                detachWaiter(err);
            }, timeoutMs);
            if (typeof timer.unref === 'function') timer.unref();
        }

        item.waiters.add(waiter);
    });
}

function queueEdgeEmbedding(text, opts, modelName, key) {
    const priorityName = opts?.priority || 'cron';
    const priority = edgeEmbeddingPriority(priorityName);
    const timeoutMs = EDGE_QUEUE_TIMEOUT_MS[priorityName] ?? EDGE_QUEUE_TIMEOUT_MS.cron;

    // Freno de mano: en CRITICAL se difieren/rechazan tareas `cron` sin corromper RLHF.
    if (priorityName === 'cron' && isSystemCritical()) {
        const err = new Error('Sistema en estado CRITICAL: tarea de embeddings diferida.');
        err.code = 'SYSTEM_CRITICAL_DEFERRED';
        err.statusCode = 503;
        return Promise.reject(err);
    }

    const existing = inFlightEmbeddings.get(key);
    if (existing && !existing.cancelled) {
        // Promover prioridad si llega un caller más urgente (ej. 'query' sobre 'cron').
        if (!existing.started && priority < existing.priority) {
            existing.priority = priority;
        }
        return attachEdgeWaiter(existing, timeoutMs, opts?.signal);
    }

    const item = {
        key,
        text,
        opts,
        modelName,
        priority,
        started: false,
        cancelled: false,
        waiters: new Set(),
        settleSuccess(val) {
            if (inFlightEmbeddings.get(key) === item) inFlightEmbeddings.delete(key);
            for (const w of Array.from(item.waiters)) w.resolve(val);
            item.waiters.clear();
        },
        settleError(err) {
            if (inFlightEmbeddings.get(key) === item) inFlightEmbeddings.delete(key);
            for (const w of Array.from(item.waiters)) w.reject(err);
            item.waiters.clear();
        },
    };

    inFlightEmbeddings.set(key, item);
    const waiterPromise = attachEdgeWaiter(item, timeoutMs, opts?.signal);
    if (!item.cancelled) {
        edgeQueue.push(item);
        drainEdgeQueue();
    }
    return waiterPromise;
}

async function generateEdgeEmbedding(text, opts) {
    if (opts?.model === 'error-model') {
        throw new Error('Error en el modelo de embeddings');
    }
    const requestedModel = opts?.model || 'edge-multilingual-e5-small';
    const modelName = resolveEdgeModelName(requestedModel);

    // Single-flight dedup con waiters independientes (incluye `role` en la clave para E5).
    const key = edgeEmbeddingKey(modelName, text, opts?.role || null);
    try {
        return await queueEdgeEmbedding(text, opts, modelName, key);
    } catch (err) {
        logger.error({ err: err.message, model: requestedModel, modelName }, '[LLMHelper] Error generando embedding local con @huggingface/transformers');
        if (err && (err.code === 'EDGE_MODEL_REMOVED' || err.code === 'EMBEDDING_QUEUE_TIMEOUT' || err.code === 'SYSTEM_CRITICAL_DEFERRED' || err.code === 'EMBEDDING_ABORTED')) {
            throw err;
        }
        throw new Error(`Fallo en motor Edge AI (${modelName}): ${err.message}`);
    }
}

module.exports = {
    EDGE_HF_MODEL_MAP,
    EDGE_EMBEDDING_PRIORITY,
    EDGE_QUEUE_TIMEOUT_MS,
    resolveEdgeModelName,
    acquireEdgePipeline,
    releaseEdgePipelines,
    formatEdgeEmbeddingInput,
    generateEdgeEmbedding,
};
