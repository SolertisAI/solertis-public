'use strict';

/**
 * @file LLMHelper.js
 * @description Fachada delgada (Thin Facade) para acceso a LLMs y embeddings.
 *
 * ⚠️  NOTA ARQUITECTÓNICA (Fase 5 — Decomposición de Monolitos):
 * Este archivo se ha descompuesto en proveedores especializados bajo `llm/`:
 *   - llm/shared.js   → Utilidades de red y cuota compartidas.
 *   - llm/deepseek.js → Proveedor de DeepSeek y compatible con OpenAI Chat.
 *   - llm/gemini.js   → Proveedor de Google Gemini (Chat & Embeddings).
 *   - llm/claude.js   → Proveedor de Anthropic Claude (Messages & Tools).
 *   - llm/openai.js   → Proveedor de OpenAI (Embeddings).
 *
 * Mantiene compatibilidad total con el resto de la aplicación y expone los
 * mismos métodos y helpers de reintento/fallbacks.
 */

const nodeCrypto = require('crypto');
const { deepseekChat, deepseekChatWithTools, deepseekChatStream, CHAT_DISPATCH, TOOLS_DISPATCH } = require('./llm/deepseek');
const { geminiChat, googleEmbedding, googleEmbeddingBatch } = require('./llm/gemini');
const { claudeChatWithTools } = require('./llm/claude');
const { openaiEmbedding } = require('./llm/openai');

// Registros internos para despacho de proveedores (OCP)
const EMBEDDING_DISPATCH = {};

/**
 * Intenta parsear texto a JSON de forma segura reparando truncamientos comunes.
 *
 * @param {string} text
 * @returns {object} Objeto JSON parseado.
 */
const safeJsonParse = (text) => {
    try {
        return JSON.parse(text);
    } catch (err) {
        let fixed = text.trim();
        const stack = [];
        let inString = false;
        let escaped = false;

        for (const ch of fixed) {
            if (escaped) { escaped = false; continue; }
            if (ch === '\\' && inString) { escaped = true; continue; }
            if (ch === '"' && !escaped) { inString = !inString; continue; }
            if (inString) continue;
            if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
            if (ch === '}' || ch === ']') {
                if (stack.length > 0 && stack[stack.length - 1] === ch) stack.pop();
            }
        }

        while (stack.length > 0) {
            const closer = stack.pop();
            if (closer === '}') fixed += '}';
            else if (closer === ']') fixed += ']';
        }

        fixed = fixed.replace(/,(\s*[}\]])/g, '$1');

        try {
            return JSON.parse(fixed);
        } catch {
            const arrMatch = fixed.match(/\[[\s\S]*?\]/);
            if (arrMatch) return JSON.parse(arrMatch[0]);
            const objMatch = fixed.match(/\{[\s\S]*\}/);
            if (objMatch) return JSON.parse(objMatch[0]);
            throw err;
        }
    }
};

/**
 * Invocación a un LLM con respuesta JSON garantizada, multi-provider (M5b).
 *
 * - `deepseek` / `openai` / `openai-compat`: modo JSON nativo (`response_format: json_object`).
 * - `claude` / `gemini`: sin modo JSON nativo → se refuerza la instrucción de devolver JSON
 *   estricto y se parsea de forma tolerante (fences markdown + `safeJsonParse`).
 *
 * @param {string} systemPrompt
 * @param {string} userMessage
 * @param {object} [opts]
 * @returns {Promise<object>}
 */
const deepseekJson = async (systemPrompt, userMessage, opts = {}) => {
    const provider = String(opts.provider || 'deepseek').toLowerCase();
    const nativeJson = provider === 'deepseek' || provider === 'openai' || provider === 'openai-compat';

    // Providers sin modo JSON nativo necesitan una instrucción explícita de JSON estricto.
    const system = nativeJson
        ? systemPrompt
        : `${systemPrompt}\n\nIMPORTANTE: responde ÚNICAMENTE con un objeto JSON válido, sin bloques de código markdown ni texto adicional.`;

    const text = await deepseekChat(system, userMessage, {
        ...opts,
        responseFormat: nativeJson ? 'json' : undefined,
        temperature: opts.temperature ?? 0.2
    });

    if (typeof text !== 'string' || text.trim() === '') {
        throw new Error(`${provider} JSON parse error: respuesta vacía del modelo.`);
    }

    const jsonMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
    const jsonStr = jsonMatch ? jsonMatch[1] : text;

    try {
        return safeJsonParse(jsonStr);
    } catch (err) {
        throw new Error(`${provider} JSON parse error: ${err.message}\nRaw: ${jsonStr.slice(0, 500)}...`);
    }
};

/**
 * Genera embedding usando el provider configurado (gemini, openai).
 *
 * @param {string} text
 * @param {object} [opts] - provider, model, apiKey
 * @returns {Promise<number[]>}
 */
const getEmbedding = async (text, opts = {}) => {
    if (process.env.NODE_ENV === 'test' && !opts.forceRealEmbedding) {
        if (opts.model === 'error-model' || opts.apiKey === 'error-key') {
            throw new Error('Error en el modelo de embeddings: API Key inválida o fallo del modelo.');
        }
        if (opts.provider === 'edge-ai') {
            const registry = require('../config/modelRegistry');
            const dims = registry.getModelDimensions(opts.model) || 384;
            return Array(dims).fill(0.01);
        }
        return Array(1536).fill(0.1);
    }

    const provider = opts.provider || 'gemini';
    const handler = EMBEDDING_DISPATCH[provider];

    if (!handler) {
        throw new Error(`LLMHelper.getEmbedding: provider "${provider}" no soportado. Proveedores válidos: ${Object.keys(EMBEDDING_DISPATCH).join(', ')}.`);
    }

    return handler(text, opts);
};

// ── Registro de despachadores para OCP ────────────────────────────────────────

// Claude
CHAT_DISPATCH.claude = async (systemPrompt, userMessage, opts) => {
    const result = await claudeChatWithTools(
        systemPrompt,
        [{ role: 'user', content: userMessage }],
        [],
        opts
    );
    return result.content || '';
};
TOOLS_DISPATCH.claude = claudeChatWithTools;

// Gemini
CHAT_DISPATCH.gemini = async (systemPrompt, userMessage, opts) => {
    const registry = require('../config/modelRegistry');
    const defaultModel = registry.getDefaultModel('gemini') || 'gemini-2.0-flash';
    const prompt = `${systemPrompt}\n\n${userMessage}`;
    return geminiChat(prompt, {
        temperature: opts.temperature ?? 0.3,
        maxTokens: opts.maxTokens ?? 2048,
        model: opts.model || defaultModel,
        apiKey: opts.apiKey,
    });
};

TOOLS_DISPATCH.gemini = async (systemPrompt, messages, _tools, opts) => {
    const registry = require('../config/modelRegistry');
    const defaultModel = registry.getDefaultModel('gemini') || 'gemini-2.0-flash';
    const prompt = systemPrompt + '\n\n' + messages.map(m => `${m.role}: ${m.content}`).join('\n');
    const text = await geminiChat(prompt, {
        temperature: opts.temperature ?? 0.3,
        maxTokens: opts.maxTokens ?? 4096,
        model: opts.model || defaultModel,
        apiKey: opts.apiKey,
    });
    return { content: text, tool_calls: null };
};

const logger = require('../lib/logger');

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

// Single-flight dedup: clave (modelo:sha256(texto)) → promise compartido.
// La clave solo se elimina en el `.finally()` del cómputo real (nunca por el
// AbortSignal/timeout de un caller individual).
const inFlightEmbeddings = new Map();
const edgeQueue = [];
let edgeQueueRunning = false;

function resolveEdgeModelName(requestedModel) {
    const raw = String(requestedModel || 'edge-multilingual-e5-small');

    // Fase 1.1: único modelo Edge soportado es `multilingual-e5-small` (384d).
    // Rechazar modelos retirados (bge/nomic) o de dimensión distinta (768d) con
    // error explícito, en vez de redirigirlos silenciosamente a 384d.
    const registry = require('../config/modelRegistry');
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
        const { systemHealthGovernor } = require('./monitoring/SystemHealthGovernor');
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

// Embedding Providers
EMBEDDING_DISPATCH.gemini = async (text, opts) => {
    return googleEmbedding(text, opts.apiKey, opts.model);
};

EMBEDDING_DISPATCH.openai = async (text, opts) => {
    return openaiEmbedding(text, opts);
};

EMBEDDING_DISPATCH['edge-ai'] = async (text, opts) => {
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
};



module.exports = {
    deepseekChat,
    deepseekChatWithTools,
    deepseekChatStream,
    deepseekJson,
    safeJsonParse,
    googleEmbedding,
    googleEmbeddingBatch,
    geminiChat,
    getEmbedding,
    openaiEmbedding,
    acquireEdgePipeline,
    releaseEdgePipelines,
    formatEdgeEmbeddingInput,
};
