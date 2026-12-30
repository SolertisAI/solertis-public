import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockExtractor = vi.fn(async (text: string) => ({
  data: new Float32Array(
    Array.from({ length: 384 }, (_, i) => (text.length + i) / 1000),
  ),
}));

const mockPipeline = vi.fn(async () => mockExtractor);

vi.mock("@huggingface/transformers", () => ({
  pipeline: mockPipeline,
}));

import {
  chunkEdgeText,
  computeChunkSha256,
  resolveEdgeModel,
  preloadEdgeModel,
  embedSingleText,
  formatEdgeTextForModel,
  vectorizeDocumentForEdgeIngest,
  releaseEdgeWorker,
  WORKER_IDLE_TTL_MS,
  WORKER_REQUEST_TIMEOUT_MS,
} from "./edgeAiEmbedder";

describe("edgeAiEmbedder (DT6 Opción B)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps Edge AI model IDs to HuggingFace ONNX repositories and expected dimensions", () => {
    expect(resolveEdgeModel("edge-multilingual-e5-small")).toEqual({
      hfModel: "Xenova/multilingual-e5-small",
      dimensions: 384,
    });
    expect(resolveEdgeModel("edge-bge-small-en-v1.5")).toEqual({
      hfModel: "Xenova/bge-small-en-v1.5",
      dimensions: 384,
    });
    expect(resolveEdgeModel("edge-nomic-embed-text-v1.5")).toEqual({
      hfModel: "nomic-ai/nomic-embed-text-v1.5",
      dimensions: 768,
    });
  });

  it("chunks text with configurable size and overlap", () => {
    const text = "A".repeat(300) + "B".repeat(300);
    const chunks = chunkEdgeText(text, 400, 50);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].length).toBe(400);
    expect(chunks[1].length).toBe(250);
  });

  it("computes deterministic 64-char SHA-256 hex content_hash via Web Crypto API", async () => {
    const h1 = await computeChunkSha256("  Hola Solertis Edge AI  ");
    const h2 = await computeChunkSha256("Hola Solertis Edge AI");
    expect(h1).toHaveLength(64);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
  });

  it("preloads @huggingface/transformers feature-extraction pipeline and embeds single text", async () => {
    const preload = await preloadEdgeModel("edge-bge-small-en-v1.5");
    expect(preload).toEqual({
      hfModel: "Xenova/bge-small-en-v1.5",
      dimensions: 384,
      ready: true,
    });
    expect(mockPipeline).toHaveBeenCalledWith(
      "feature-extraction",
      "Xenova/bge-small-en-v1.5",
      expect.objectContaining({ dtype: "q8" }),
    );

    const vec = await embedSingleText("Test sentence", "edge-bge-small-en-v1.5");
    expect(vec).toHaveLength(384);
    expect(mockExtractor).toHaveBeenCalledWith("Test sentence", {
      pooling: "mean",
      normalize: true,
    });
  });

  it("vectorizes document into chunks ready for POST /api/rags/:id/ingest/edge-chunks", async () => {
    const payload = await vectorizeDocumentForEdgeIngest({
      text: "Primer bloque de conocimiento local para vectorizar con ONNX Runtime Web.",
      modelId: "edge-multilingual-e5-small",
      sourceId: "src-local-1",
      fileName: "manual.md",
      useWorker: false,
    });

    expect(payload.sourceId).toBe("src-local-1");
    expect(payload.fileName).toBe("manual.md");
    expect(payload.expected_dimension).toBe(384);
    expect(payload.chunks).toHaveLength(1);
    expect(payload.chunks[0]).toMatchObject({
      chunkId: "src-local-1_chunk_0",
      content:
        "Primer bloque de conocimiento local para vectorizar con ONNX Runtime Web.",
      metadata: {
        source_name: "manual.md",
        source_id: "src-local-1",
        model: "Xenova/multilingual-e5-small",
        chunk_index: 0,
      },
    });
    expect(payload.chunks[0].content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.chunks[0].embedding).toHaveLength(384);
  });

  it("M3: respects NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED opt-in without mutating content or content_hash", async () => {
    const prevFlag = process.env.NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED;
    const sampleText = "Manual técnico de procedimientos operativos Solertis.";
    const expectedHash = await computeChunkSha256(sampleText);

    try {
      // Flag desactivado (default)
      process.env.NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED = "false";
      expect(formatEdgeTextForModel(sampleText, "Xenova/multilingual-e5-small", "passage")).toBe(sampleText);
      await embedSingleText("consulta de prueba", "edge-multilingual-e5-small", { useWorker: false });
      expect(mockExtractor).toHaveBeenLastCalledWith("consulta de prueba", {
        pooling: "mean",
        normalize: true,
      });

      const payloadOff = await vectorizeDocumentForEdgeIngest({
        text: sampleText,
        modelId: "edge-multilingual-e5-small",
        sourceId: "src-e5-off",
        fileName: "doc.md",
        useWorker: false,
      });
      expect(payloadOff.chunks[0].content).toBe(sampleText);
      expect(payloadOff.chunks[0].content_hash).toBe(expectedHash);

      // Flag activado
      process.env.NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED = "true";
      expect(formatEdgeTextForModel("query: ya prefijado", "Xenova/multilingual-e5-small", "query")).toBe("query: ya prefijado");
      await embedSingleText("consulta de prueba", "edge-multilingual-e5-small", { useWorker: false });
      expect(mockExtractor).toHaveBeenLastCalledWith("query: consulta de prueba", {
        pooling: "mean",
        normalize: true,
      });

      const payloadOn = await vectorizeDocumentForEdgeIngest({
        text: sampleText,
        modelId: "edge-multilingual-e5-small",
        sourceId: "src-e5-on",
        fileName: "doc.md",
        useWorker: false,
      });
      // El extractor recibe "passage: ..." pero content y content_hash permanecen intactos sin prefijo
      expect(mockExtractor).toHaveBeenLastCalledWith(`passage: ${sampleText}`, {
        pooling: "mean",
        normalize: true,
      });
      expect(payloadOn.chunks[0].content).toBe(sampleText);
      expect(payloadOn.chunks[0].content_hash).toBe(expectedHash);
    } finally {
      if (prevFlag === undefined) {
        delete process.env.NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED;
      } else {
        process.env.NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED = prevFlag;
      }
    }
  });

  describe("Web Worker lifecycle, idle auto-termination, timeout & no silent fallback", () => {
    const origWorker = globalThis.Worker;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origUserAgent = navigator.userAgent;

    class FakeWorker {
      static instances: FakeWorker[] = [];
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      terminated = false;
      messages: Array<{ id: number; type: string; texts?: string[]; hfModel?: string }> = [];
      postMessageHandler?: (msg: { id: number; type: string; texts?: string[]; hfModel?: string }, worker: FakeWorker) => void;

      constructor(_url: string, _opts?: WorkerOptions) {
        FakeWorker.instances.push(this);
      }

      postMessage(msg: { id: number; type: string; texts?: string[]; hfModel?: string }) {
        this.messages.push(msg);
        this.postMessageHandler?.(msg, this);
      }

      terminate() {
        this.terminated = true;
      }
    }

    beforeEach(() => {
      vi.useFakeTimers();
      FakeWorker.instances = [];
      Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 Chrome/120.0", configurable: true });
      URL.createObjectURL = vi.fn(() => "blob:fake-edge-worker");
      URL.revokeObjectURL = vi.fn();
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      releaseEdgeWorker();
    });

    afterEach(() => {
      releaseEdgeWorker();
      vi.useRealTimers();
      globalThis.Worker = origWorker;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      Object.defineProperty(navigator, "userAgent", { value: origUserAgent, configurable: true });
    });

    it("auto-terminates idle Web Worker after WORKER_IDLE_TTL_MS", async () => {
      const vec = [0.1, 0.2, 0.3];
      const promise = embedSingleText("hola mundo", "edge-bge-small-en-v1.5", { useWorker: true });
      const worker = FakeWorker.instances[0];
      expect(worker).toBeDefined();
      const msg = worker.messages[0];
      worker.onmessage?.({ data: { id: msg.id, ok: true, vectors: [vec] } } as MessageEvent);

      await expect(promise).resolves.toEqual(vec);
      expect(worker.terminated).toBe(false);

      vi.advanceTimersByTime(WORKER_IDLE_TTL_MS - 1);
      expect(worker.terminated).toBe(false);

      vi.advanceTimersByTime(1);
      expect(worker.terminated).toBe(true);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:fake-edge-worker");
    });

    it("times out pending worker request without silently falling back to main thread", async () => {
      const promise = embedSingleText("timeout test", "edge-bge-small-en-v1.5", { useWorker: true });
      const assertion = expect(promise).rejects.toThrow(/timed out/i);

      await vi.advanceTimersByTimeAsync(WORKER_REQUEST_TIMEOUT_MS);
      await assertion;

      expect(mockExtractor).not.toHaveBeenCalled();
    });

    it("propagates worker error without falling back to main thread and releaseEdgeWorker rejects in-flight", async () => {
      const errPromise = embedSingleText("boom", "edge-bge-small-en-v1.5", { useWorker: true });
      const worker = FakeWorker.instances[0];
      worker.onerror?.({ message: "WASM OOM" } as ErrorEvent);
      await expect(errPromise).rejects.toThrow(/WASM OOM/);
      expect(worker.terminated).toBe(true);
      expect(mockExtractor).not.toHaveBeenCalled();

      const inFlight = embedSingleText("cancel me", "edge-bge-small-en-v1.5", { useWorker: true });
      const worker2 = FakeWorker.instances[1];
      releaseEdgeWorker("manual cleanup");
      await expect(inFlight).rejects.toThrow(/manual cleanup/);
      expect(worker2.terminated).toBe(true);
      expect(mockExtractor).not.toHaveBeenCalled();
    });
  });
});
