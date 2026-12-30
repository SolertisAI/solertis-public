/**
 * SOLERTIS — Edge AI Embedder (DT6 Opción B).
 *
 * Vectorización 100% local en el navegador con `@huggingface/transformers`
 * (`pipeline('feature-extraction', modelName, ...)` con `pooling: 'mean'` y `normalize: true`).
 *
 * Soporta ejecución en Web Worker para no bloquear el hilo principal de la UI,
 * con fallback limpio en hilo principal o entornos de test (JSDOM / Vitest)
 * donde `Worker` no esté disponible.
 */

export const DEFAULT_EDGE_CHUNK_SIZE = 400;
export const DEFAULT_EDGE_CHUNK_OVERLAP = 50;
export const WORKER_IDLE_TTL_MS = 60_000;
export const WORKER_REQUEST_TIMEOUT_MS = 60_000;

export const EDGE_MODEL_MAPPING: Record<string, { hfModel: string; dimensions: number }> = {
  "edge-multilingual-e5-small": {
    hfModel: "Xenova/multilingual-e5-small",
    dimensions: 384,
  },
  "edge-bge-small-en-v1.5": {
    hfModel: "Xenova/bge-small-en-v1.5",
    dimensions: 384,
  },
  "edge-nomic-embed-text-v1.5": {
    hfModel: "nomic-ai/nomic-embed-text-v1.5",
    dimensions: 768,
  },
};

export interface EdgeChunkPayload {
  chunkId: string;
  content: string;
  content_hash: string;
  embedding: number[];
  metadata?: {
    source_name?: string;
    source_id?: string;
    model?: string;
    chunk_index?: number;
    [key: string]: unknown;
  };
}

export interface EdgeIngestPayload {
  sourceId: string;
  fileName: string;
  expected_dimension: number;
  expectedDimension?: number;
  chunks: EdgeChunkPayload[];
}

export interface PrepareEdgeChunksInput {
  text: string;
  modelId?: string;
  sourceId?: string;
  fileName?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  useWorker?: boolean;
}

/**
 * Resuelve el identificador de HuggingFace y la dimensión esperada para un modelo Edge AI.
 */
export function resolveEdgeModel(modelId?: string): { hfModel: string; dimensions: number } {
  if (!modelId) {
    return EDGE_MODEL_MAPPING["edge-multilingual-e5-small"];
  }
  if (EDGE_MODEL_MAPPING[modelId]) {
    return EDGE_MODEL_MAPPING[modelId];
  }
  if (modelId.includes("bge-small")) {
    return EDGE_MODEL_MAPPING["edge-bge-small-en-v1.5"];
  }
  if (modelId.includes("nomic-embed")) {
    return EDGE_MODEL_MAPPING["edge-nomic-embed-text-v1.5"];
  }
  if (modelId.includes("multilingual-e5")) {
    return EDGE_MODEL_MAPPING["edge-multilingual-e5-small"];
  }
  return {
    hfModel: modelId,
    dimensions: 384,
  };
}

/**
 * Divide un texto en chunks con tamaño y solapamiento configurables (misma semántica que backend Chunker.js).
 */
export function chunkEdgeText(
  text: string,
  size: number = DEFAULT_EDGE_CHUNK_SIZE,
  overlap: number = DEFAULT_EDGE_CHUNK_OVERLAP,
): string[] {
  const normalized = String(text ?? "").trim();
  if (!normalized) return [];
  if (typeof size !== "number" || size <= 0) {
    throw new Error(`[edgeAiEmbedder] chunkSize debe ser > 0. Recibido: ${size}`);
  }
  if (typeof overlap !== "number" || overlap < 0) {
    throw new Error(`[edgeAiEmbedder] chunkOverlap debe ser >= 0. Recibido: ${overlap}`);
  }
  if (overlap >= size) {
    throw new Error(
      `[edgeAiEmbedder] chunkOverlap (${overlap}) debe ser menor que chunkSize (${size}).`,
    );
  }

  const chunks: string[] = [];
  let i = 0;
  while (i < normalized.length) {
    const slice = normalized.slice(i, i + size).trim();
    if (slice.length > 0) {
      chunks.push(slice);
    }
    i += size - overlap;
  }
  return chunks;
}

/**
 * Calcula el hash SHA-256 hexadecimal en minúsculas de un texto normalizado (`trim()`),
 * usando `crypto.subtle.digest('SHA-256', ...)` en el navegador.
 */
export async function computeChunkSha256(content: string): Promise<string> {
  const normalized = String(content ?? "").trim();
  const encoder = new TextEncoder();
  const data = encoder.encode(normalized);

  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.subtle) {
    const hashBuffer = await globalThis.crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // Fallback para entornos sin SubtleCrypto
  let h1 = 0xdeadbeef ^ normalized.length;
  let h2 = 0x41c6ce57 ^ normalized.length;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const baseHex =
    (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  return baseHex.repeat(4).slice(0, 64);
}

type FeatureExtractionPipeline = (
  text: string | string[],
  options?: { pooling?: "mean" | "cls" | "none"; normalize?: boolean },
) => Promise<{ data?: ArrayLike<number>; tolist?: () => unknown }>;

const pipelineCache = new Map<string, Promise<FeatureExtractionPipeline>>();

async function getMainThreadExtractor(hfModel: string): Promise<FeatureExtractionPipeline> {
  const cached = pipelineCache.get(hfModel);
  if (cached) return cached;

  const promise = (async () => {
    const transformers = await import("@huggingface/transformers");
    const pipelineFn = transformers.pipeline as unknown as (
      task: string,
      model: string,
      options?: Record<string, unknown>,
    ) => Promise<FeatureExtractionPipeline>;
    return pipelineFn("feature-extraction", hfModel, {
      dtype: "q8",
    });
  })();

  pipelineCache.set(hfModel, promise);
  promise.catch(() => {
    pipelineCache.delete(hfModel);
  });
  return promise;
}

function extractVectorFromOutput(output: {
  data?: ArrayLike<number>;
  tolist?: () => unknown;
}): number[] {
  if (output && output.data && typeof output.data.length === "number") {
    return Array.from(output.data, (v) => Number(v));
  }
  if (output && typeof output.tolist === "function") {
    const list = output.tolist();
    if (Array.isArray(list)) {
      const flat = Array.isArray(list[0]) ? (list[0] as number[]) : (list as number[]);
      return flat.map((v) => Number(v));
    }
  }
  throw new Error("[edgeAiEmbedder] Salida inválida del pipeline de feature-extraction.");
}

function canUseEdgeWorker(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof Worker !== "undefined" &&
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function" &&
    !(typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent || ""))
  );
}

/**
 * Ejecuta feature-extraction en un Web Worker dedicado si está disponible en el navegador.
 * Si `useWorker` es `true` y el entorno soporta Worker, propaga el error del Worker
 * en lugar de hacer fallback silencioso al hilo principal de la UI.
 * El camino directo solo se usa cuando `useWorker === false` o no hay soporte de Worker (ej. JSDOM/Vitest).
 */
async function embedTextsWithWorkerOrMain(
  texts: string[],
  hfModel: string,
  useWorker = true,
): Promise<number[][]> {
  const canUseWorker = useWorker && canUseEdgeWorker();

  if (canUseWorker) {
    try {
      return await runEmbeddingWorker(texts, hfModel);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`[edgeAiEmbedder] Error en Web Worker ONNX: ${message}`);
    }
  }

  const extractor = await getMainThreadExtractor(hfModel);
  const vectors: number[][] = [];
  for (const text of texts) {
    const out = await extractor(text, { pooling: "mean", normalize: true });
    vectors.push(extractVectorFromOutput(out));
  }
  return vectors;
}

// ── Web Worker Singleton persistente (Fase 2 + Sprint 3.4 lifecycle/timeout) ─
// Un único worker por sesión (protocolo { id, type: 'preload' | 'embed', texts, hfModel }),
// con timeout por petición (60s), auto-terminación por inactividad (60s) para liberar
// 150–300 MB de WASM y reinicio automático ante `onerror`.

let singletonWorker: Worker | null = null;
let singletonBlobUrl: string | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let workerSeq = 0;
const pendingWorkerRequests = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

const EDGE_WORKER_SOURCE = `
  let extractorPromise = null;
  let loadedModel = null;
  self.onmessage = async (event) => {
    const { id, type, texts, hfModel } = event.data || {};
    try {
      const { pipeline } = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js");
      if (!extractorPromise || loadedModel !== hfModel) {
        loadedModel = hfModel;
        extractorPromise = pipeline("feature-extraction", hfModel, { dtype: "q8" });
      }
      if (type === "preload") {
        await extractorPromise;
        self.postMessage({ id, ok: true, type: "preload" });
        return;
      }
      const extractor = await extractorPromise;
      const vectors = [];
      for (const t of texts) {
        const out = await extractor(t, { pooling: "mean", normalize: true });
        vectors.push(Array.from(out.data));
      }
      self.postMessage({ id, ok: true, type: "embed", vectors });
    } catch (err) {
      self.postMessage({ id, ok: false, type, error: err && err.message ? err.message : String(err) });
    }
  };
`;

function clearWorkerIdleTimer() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function terminateSingletonWorker() {
  clearWorkerIdleTimer();
  if (singletonWorker) {
    singletonWorker.terminate();
    singletonWorker = null;
  }
  if (singletonBlobUrl) {
    URL.revokeObjectURL(singletonBlobUrl);
    singletonBlobUrl = null;
  }
}

function scheduleWorkerIdleRelease() {
  clearWorkerIdleTimer();
  if (!singletonWorker || pendingWorkerRequests.size > 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pendingWorkerRequests.size === 0) {
      releaseEdgeWorker("Edge AI Web Worker released after idle timeout");
    }
  }, WORKER_IDLE_TTL_MS);
}

/**
 * Termina inmediatamente el Web Worker ONNX activo, cancela el timer de inactividad,
 * rechaza cualquier petición en vuelo y resetea el estado singleton para liberar memoria WASM.
 */
export function releaseEdgeWorker(reason = "Edge AI Web Worker released"): void {
  clearWorkerIdleTimer();
  const failure = new Error(reason);
  for (const [, pending] of pendingWorkerRequests) {
    clearTimeout(pending.timer);
    pending.reject(failure);
  }
  pendingWorkerRequests.clear();
  terminateSingletonWorker();
}

function getEdgeWorker(): Worker {
  if (singletonWorker) return singletonWorker;
  const blob = new Blob([EDGE_WORKER_SOURCE], { type: "application/javascript" });
  singletonBlobUrl = URL.createObjectURL(blob);
  singletonWorker = new Worker(singletonBlobUrl, { type: "module" });

  singletonWorker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; vectors?: number[][]; error?: string }>) => {
    const { id, ok, vectors, error } = e.data || {};
    const pending = pendingWorkerRequests.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingWorkerRequests.delete(id);
    scheduleWorkerIdleRelease();
    if (ok) pending.resolve(vectors ?? true);
    else pending.reject(new Error(error || "Edge AI Web Worker failed"));
  };

  singletonWorker.onerror = (err) => {
    releaseEdgeWorker(err?.message || "Edge AI Web Worker error");
  };

  return singletonWorker;
}

function requestFromWorker(
  type: "preload" | "embed",
  payload: { texts?: string[]; hfModel?: string },
): Promise<number[][] | boolean> {
  return new Promise((resolve, reject) => {
    clearWorkerIdleTimer();
    const id = ++workerSeq;
    const timer = setTimeout(() => {
      const pending = pendingWorkerRequests.get(id);
      if (!pending) return;
      pendingWorkerRequests.delete(id);
      scheduleWorkerIdleRelease();
      pending.reject(
        new Error(`Edge AI Web Worker request timed out after ${WORKER_REQUEST_TIMEOUT_MS}ms`),
      );
    }, WORKER_REQUEST_TIMEOUT_MS);

    pendingWorkerRequests.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
      timer,
    });

    try {
      const worker = getEdgeWorker();
      worker.postMessage({ id, type, ...payload });
    } catch (err) {
      clearTimeout(timer);
      pendingWorkerRequests.delete(id);
      scheduleWorkerIdleRelease();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function runEmbeddingWorker(texts: string[], hfModel: string): Promise<number[][]> {
  return requestFromWorker("embed", { texts, hfModel }) as Promise<number[][]>;
}

/**
 * Precarga el pipeline local de `@huggingface/transformers` para el modelo seleccionado.
 */
export async function preloadEdgeModel(modelId?: string): Promise<{
  hfModel: string;
  dimensions: number;
  ready: boolean;
}> {
  const { hfModel, dimensions } = resolveEdgeModel(modelId);

  // Fase 2: precargar exclusivamente en el Web Worker persistente cuando el navegador
  // soporta Workers (evita cargar ~90 MB dos veces entre hilo principal y Worker y
  // nunca hace fallback silencioso al hilo principal si el Worker falla).
  if (canUseEdgeWorker()) {
    try {
      await requestFromWorker("preload", { hfModel });
      return { hfModel, dimensions, ready: true };
    } catch {
      return { hfModel, dimensions, ready: false };
    }
  }

  try {
    await getMainThreadExtractor(hfModel);
    return { hfModel, dimensions, ready: true };
  } catch {
    return { hfModel, dimensions, ready: false };
  }
}

/**
 * Aplica prefijos E5 (`query: ` / `passage: `) de forma opt-in cuando
 * `NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED === "true"` y el modelo es familia E5.
 * Nunca duplica un prefijo existente.
 */
export function formatEdgeTextForModel(
  text: string,
  hfModel: string,
  role?: "query" | "passage" | null,
): string {
  const clean = String(text ?? "").trim();
  const prefixesEnabled = process.env.NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED === "true";
  if (
    prefixesEnabled &&
    /e5/i.test(String(hfModel || "")) &&
    (role === "query" || role === "passage")
  ) {
    if (/^(query|passage):\s+/i.test(clean)) {
      return clean;
    }
    return `${role}: ${clean}`;
  }
  return clean;
}

/**
 * Vectoriza un único texto con `@huggingface/transformers` (`pooling: 'mean'`, `normalize: true`).
 */
export async function embedSingleText(
  text: string,
  modelId?: string,
  options?: { useWorker?: boolean; role?: "query" | "passage" | null },
): Promise<number[]> {
  const { hfModel } = resolveEdgeModel(modelId);
  const role = options?.role === undefined ? "query" : options.role;
  const [vector] = await embedTextsWithWorkerOrMain(
    [formatEdgeTextForModel(text, hfModel, role)],
    hfModel,
    options?.useWorker ?? false,
  );
  return vector;
}

/**
 * Divide un documento/texto en chunks, calcula el `content_hash` SHA-256 hexadecimal
 * de cada chunk, genera los embeddings locales con `@huggingface/transformers` y
 * devuelve el payload exacto para `POST /api/rags/:id/ingest/edge-chunks`.
 */
export async function vectorizeDocumentForEdgeIngest(
  input: PrepareEdgeChunksInput,
): Promise<EdgeIngestPayload> {
  const {
    text,
    modelId,
    sourceId = `edge_src_${Date.now()}`,
    fileName = "edge_ingest.txt",
    chunkSize = DEFAULT_EDGE_CHUNK_SIZE,
    chunkOverlap = DEFAULT_EDGE_CHUNK_OVERLAP,
    useWorker = true,
  } = input;

  const { hfModel, dimensions } = resolveEdgeModel(modelId);
  const rawChunks = chunkEdgeText(text, chunkSize, chunkOverlap);

  if (rawChunks.length === 0) {
    return {
      sourceId,
      fileName,
      expected_dimension: dimensions,
      expectedDimension: dimensions,
      chunks: [],
    };
  }

  const textsToEmbed = rawChunks.map((chunk) => formatEdgeTextForModel(chunk, hfModel, "passage"));
  const [hashes, embeddings] = await Promise.all([
    Promise.all(rawChunks.map((chunk) => computeChunkSha256(chunk))),
    embedTextsWithWorkerOrMain(textsToEmbed, hfModel, useWorker),
  ]);

  const chunks: EdgeChunkPayload[] = rawChunks.map((content, idx) => ({
    chunkId: `${sourceId}_chunk_${idx}`,
    content,
    content_hash: hashes[idx],
    embedding: embeddings[idx],
    metadata: {
      source_name: fileName,
      source_id: sourceId,
      model: hfModel,
      chunk_index: idx,
    },
  }));

  return {
    sourceId,
    fileName,
    expected_dimension: embeddings[0]?.length || dimensions,
    expectedDimension: embeddings[0]?.length || dimensions,
    chunks,
  };
}
