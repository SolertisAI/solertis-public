/**
 * SOLERTIS — RAG service.
 *
 * Covers all RagNode / RagConfig / Tool operations exposed by the backend.
 * Maps 1:1 to the routes listed in brain.cortex:
 *   GET  /api/rags/dashboard
 *   POST /api/rags
 *   GET  /api/rags/:id
 *   PUT  /api/rags/:id/tools/:tool_id/promote
 *   POST /api/rags/:id/chat           (Neo4jInferenceService)
 */

import {
  API_BASE_URL,
  ApiRequestError,
  apiRequest,
  generateIdempotencyKey,
  getJwt,
} from "./apiClient";
import type {
  ApiChatHistoryMessage,
  ApiChatRequest,
  ApiChatResponse,
  ApiChatSession,
  ApiDashboardResponse,
  ApiRagNode,
  ApiRagConfig,
  EvalDetailResult,
  CommunityBenchmarkSearchResult,
} from "@/types/api";
import type { CreateRagForm } from "@/data/create-rag";

export interface CommunityCapacitySummary {
  available: boolean;
  communityConfigured: boolean;
  waitlistRequired: boolean;
  hardCapRatio: number;
  usagePercent: number;
  global: {
    usedBytes: number;
    maxBytes: number;
    hardCapBytes: number;
    usedNodes: number;
    maxNodes: number;
    hardCapNodes: number;
    activeRags: number;
    waitlistCount: number;
  };
  userQuota: {
    usedBytes: number;
    maxBytes: number;
    usedNodes: number;
    maxNodes: number;
    usedRags: number;
    maxRags: number;
  };
}

export interface JobStatusRecord {
  id: string;
  type: string;
  status: string;
  progress: number;
  output: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface EvaluationModelRecord {
  id: string;
  provider: string;
  model_name: string;
  created_at: string;
}

const DEFAULT_CHAT_STREAM_IDLE_TIMEOUT_MS = 45_000;

export interface RAGApiKey {
  id: string;
  /** Prefijo legible (sk-rag-xxxxxxxx). El valor completo ya no se lista (T3). */
  api_key_prefix: string;
  /** Show-once: solo presente en la respuesta de creación, nunca en listados. */
  api_key?: string;
  provider_name?: string;
  created_at: string;
}


export const ragService = {
  /** GET /api/rags/dashboard */
  async dashboard(): Promise<ApiDashboardResponse> {
    return apiRequest("/rags/dashboard");
  },

  /** GET /api/rags/top-competitions?limit=N */
  async getTopCompetitions(limit = 4): Promise<ApiDashboardResponse> {
    return apiRequest(`/rags/top-competitions?limit=${limit}`);
  },

  /** GET /api/rags/top-trending?limit=N */
  async getTopTrending(limit = 4): Promise<ApiDashboardResponse> {
    return apiRequest(`/rags/top-trending?limit=${limit}`);
  },

  /** GET /api/rags/:id (soporta ID o slug público) */
  async getById(id: string): Promise<ApiRagNode> {
    const res = await apiRequest<{ data: ApiRagNode }>(`/rags/${encodeURIComponent(id)}`);
    return res.data;
  },

  /** GET /api/rags/community-capacity */
  async getCommunityCapacity(): Promise<CommunityCapacitySummary> {
    const res = await apiRequest<{ status: string; data: CommunityCapacitySummary }>("/rags/community-capacity");
    return res.data;
  },

  /** POST /api/rags/community-waitlist */
  async joinCommunityWaitlist(payload: {
    email: string;
    desiredRagName?: string;
    useCase?: string;
    estimatedMb?: number;
  }): Promise<{ message: string; data: { id: string; email: string; status: string } }> {
    return apiRequest("/rags/community-waitlist", {
      method: "POST",
      body: payload,
    });
  },

  /** DELETE /api/rags/:id */
  async delete(id: string): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  /** PATCH /api/rags/:id/status */
  async updateStatus(id: string, status: "online" | "degraded"): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/status`, {
      method: "PATCH",
      body: { status },
    });
  },

  /** PATCH /api/rags/:id/top-k */
  async updateTopK(id: string, topK: number): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/top-k`, {
      method: "PATCH",
      body: { topK },
    });
  },

  /** PATCH /api/rags/:id/models */
  async updateModels<T extends object>(id: string, models: T): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/models`, {
      method: "PATCH",
      body: models,
    });
  },

  /** PATCH /api/rags/:id/pricing */
  async updatePricing(id: string, pricingModel: "free" | "paid", pricePerCall: number): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/pricing`, {
      method: "PATCH",
      body: { pricingModel, pricePerCall },
    });
  },

  /** PATCH /api/rags/:id/ragas-metrics */
  async updateRagasMetrics<T extends object>(id: string, ragasMetrics: T): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/ragas-metrics`, {
      method: "PATCH",
      body: { ragasMetrics },
    });
  },

  /** PATCH /api/rags/:id/visibility */
  async updateVisibility(id: string, visibility: "public" | "private"): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/visibility`, {
      method: "PATCH",
      body: { visibility },
    });
  },

  /** PATCH /api/rags/:id/advanced-config */
  async updateAdvancedConfig(id: string, updates: Record<string, unknown>): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/advanced-config`, {
      method: "PATCH",
      body: updates,
    });
  },

  /** PATCH /api/rags/:id/structured-about */
  async updateStructuredDescription(
    id: string,
    structuredDescription: NonNullable<ApiRagNode["structured_description"]> | Record<string, unknown>
  ): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(id)}/structured-about`, {
      method: "PATCH",
      body: { structuredDescription },
    });
  },

  /**
   * POST /api/rags
   *
   * Punto final del formulario de creación. El backend:
   *   1. Crea el RagNode + RagConfig + Tools + DataSources en Supabase (via
   *      NodeManagerService).
   *   2. Devuelve el nodo creado.
   */
  async create(form: CreateRagForm): Promise<{
    message: string;
    data: {
      rag: ApiRagNode;
      config: ApiRagConfig;
    };
  }> {
    return apiRequest("/rags", { method: "POST", body: form, timeoutMs: 60000 });
  },

  /** POST /api/rags/:id/sources */
  async addSource<T extends object>(ragId: string, sourceData: T): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/sources`, {
      method: "POST",
      body: sourceData,
    });
  },

  /**
   * POST /api/rags/:id/ingest/edge-chunks
   * Ingiere chunks pre-vectorizados por Edge AI en el cliente (DT6).
   */
  async ingestEdgeChunks(
    ragId: string,
    payload: {
      sourceId?: string;
      fileName?: string;
      expected_dimension?: number;
      expectedDimension?: number;
      isLastBatch?: boolean;
      chunks: {
        chunkId?: string;
        content: string;
        content_hash: string;
        embedding: number[];
        metadata?: Record<string, unknown>;
      }[];
      targetEngine?: string;
    },
    idempotencyKey?: string,
  ): Promise<{
    message: string;
    data: {
      chunksProcessed: number;
      nodesCreated: number;
      deduplicated: boolean;
      deduplicatedCount: number;
      sourceId: string | null;
      outboxId?: string | null;
      status?: string;
      vectorIds?: string[];
    };
  }> {
    const key = idempotencyKey ?? generateIdempotencyKey();
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/ingest/edge-chunks`, {
      method: "POST",
      body: { ...payload, idempotencyKey: key },
      headers: {
        "X-Idempotency-Key": key,
      },
      timeoutMs: 60000,
    });
  },

  /**
   * Envía chunks Edge AI troceados en lotes de `batchSize` (default 128) con
   * `isLastBatch` explícito para el esquema "Todo o Nada por Archivo" (Fase 2).
   */
  async ingestEdgeChunksBatched(
    ragId: string,
    payload: {
      sourceId?: string;
      fileName?: string;
      expected_dimension?: number;
      expectedDimension?: number;
      chunks: {
        chunkId?: string;
        content: string;
        content_hash: string;
        embedding: number[];
        metadata?: Record<string, unknown>;
      }[];
      targetEngine?: string;
    },
    opts?: {
      batchSize?: number;
      onProgress?: (info: {
        batchIndex: number;
        totalBatches: number;
        uploadedChunks: number;
        totalChunks: number;
      }) => void;
    },
  ) {
    const batchSize = Math.max(1, Math.min(opts?.batchSize ?? 128, 200));
    const totalChunks = payload.chunks.length;
    const totalBatches = Math.max(1, Math.ceil(totalChunks / batchSize));
    const stableSourceId = payload.sourceId || `edge_src_${Date.now()}`;

    let lastResponse: Awaited<ReturnType<typeof ragService.ingestEdgeChunks>> | null = null;
    for (let i = 0; i < totalChunks; i += batchSize) {
      const slice = payload.chunks.slice(i, i + batchSize);
      const isLastBatch = i + batchSize >= totalChunks;
      const batchIndex = Math.floor(i / batchSize) + 1;
      lastResponse = await ragService.ingestEdgeChunks(ragId, {
        ...payload,
        sourceId: stableSourceId,
        chunks: slice,
        isLastBatch,
      });
      opts?.onProgress?.({
        batchIndex,
        totalBatches,
        uploadedChunks: Math.min(i + slice.length, totalChunks),
        totalChunks,
      });
    }
    return lastResponse;
  },

  /** DELETE /api/rags/:id/sources/:sourceId */
  async deleteSource(ragId: string, sourceId: string): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/sources/${encodeURIComponent(sourceId)}`, {
      method: "DELETE",
    });
  },

  /** POST /api/rags/:id/sources/:sourceId/ingest */
  async ingestSqlSource(ragId: string, sourceId: string): Promise<{ message: string; jobId: string }> {
    const res = await apiRequest<{ data: { message: string; jobId: string } }>(
      `/rags/${encodeURIComponent(ragId)}/sources/${encodeURIComponent(sourceId)}/ingest`,
      { method: "POST" }
    );
    return res.data;
  },

  /** POST /api/rags/:id/tools */
  async addTool<T extends object>(ragId: string, toolData: T): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/tools`, { method: "POST", body: toolData });
  },

  /** DELETE /api/rags/:id/tools/:toolId */
  async deleteTool(ragId: string, toolId: string): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/tools/${encodeURIComponent(toolId)}`, { method: "DELETE" });
  },

  /** POST /api/rags/:id/prompts */
  async addPrompt<T extends object>(ragId: string, promptData: T): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/prompts`, { method: "POST", body: promptData });
  },

  /** DELETE /api/rags/:id/prompts/:index */
  async deletePrompt(ragId: string, index: number): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/prompts/${index}`, { method: "DELETE" });
  },

  /** POST /api/rags/:id/skills */
  async addSkill(ragId: string, skill: { name: string; description: string; content: string }): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/skills`, { method: "POST", body: skill });
  },

  /** DELETE /api/rags/:id/skills/:skillId */
  async deleteSkill(ragId: string, skillId: string): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/skills/${encodeURIComponent(skillId)}`, { method: "DELETE" });
  },

  /** PATCH /api/rags/:id/about */
  async updateAbout(ragId: string, longDescription: string): Promise<Record<string, unknown>> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/about`, { method: "PATCH", body: { longDescription } });
  },

  /**
   * POST /api/rags/:id/chat
   *
   * Llama al Neo4jInferenceService. El backend:
   *   1. Busca las credenciales Neo4j en RagConfigs.
   *   2. Ejecuta Cypher parametrizado para extraer nodos relevantes.
   *   3. Envía contexto + prompt al LLM.
   *   4. Devuelve la respuesta + los nodos recuperados + métricas.
   */
  async chat(ragId: string, req: ApiChatRequest): Promise<ApiChatResponse> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/chat`, {
      method: "POST",
      body: { ...req, rag_id: ragId },
    });
  },

  /**
   * POST /api/rags/:id/chat (SSE Streaming + JSON fallback — CU08 / DT9)
   *
   * Envía `Accept: text/event-stream` y `stream: true`, procesando eventos SSE
   * (`event: token`, `event: complete`, `event: error`, `data: [DONE]`).
   * Si el servidor responde `application/json`, degrada limpiamente a JSON.
   */
  async chatStream(
    ragId: string,
    req: ApiChatRequest,
    callbacks: {
      onToken?: (token: string) => void;
      onComplete?: (response: ApiChatResponse) => void;
      signal?: AbortSignal;
      idempotencyKey?: string;
      idleTimeoutMs?: number;
    } = {},
  ): Promise<ApiChatResponse> {
    const path = `/rags/${encodeURIComponent(ragId)}/chat`;
    const url = `${API_BASE_URL}${path}`;
    const headers: Record<string, string> = {
      Accept: "text/event-stream, application/json",
      "Content-Type": "application/json",
      "X-Idempotency-Key": callbacks.idempotencyKey ?? generateIdempotencyKey(),
    };
    const token = getJwt();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const idleTimeoutMs = callbacks.idleTimeoutMs ?? DEFAULT_CHAT_STREAM_IDLE_TIMEOUT_MS;
    const streamController = new AbortController();
    const callerSignal = callbacks.signal;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;

    const createStreamTimeoutError = () => {
      const err = new Error(
        `La transmisión del chat excedió el tiempo de inactividad (${idleTimeoutMs}ms).`,
      ) as Error & { code: string };
      err.name = "TimeoutError";
      err.code = "STREAM_TIMEOUT";
      return err;
    };

    const clearIdleTimer = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const resetIdleTimer = () => {
      clearIdleTimer();
      idleTimer = setTimeout(() => {
        timedOut = true;
        streamController.abort(createStreamTimeoutError());
      }, idleTimeoutMs);
    };

    const onCallerAbort = () => {
      streamController.abort(
        callerSignal?.reason ?? new DOMException("The operation was aborted.", "AbortError"),
      );
    };

    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
      } else {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let completedCleanly = false;

    try {
      resetIdleTimer();
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          credentials: "include",
          headers,
          body: JSON.stringify({ ...req, rag_id: ragId, stream: true }),
          signal: streamController.signal,
        });
      } catch (err) {
        if (timedOut) {
          throw createStreamTimeoutError();
        }
        throw err;
      }

      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();

      if (!res.ok) {
        let errBody: Record<string, unknown> = {};
        if (contentType.includes("application/json")) {
          try {
            errBody = await res.json();
          } catch {
            // ignore parse error
          }
        }
        const message =
          (typeof errBody.message === "string" && errBody.message) ||
          (typeof errBody.error === "string" && errBody.error) ||
          (typeof errBody.mensaje === "string" && errBody.mensaje) ||
          `HTTP ${res.status}`;
        throw new ApiRequestError({
          message,
          error: typeof errBody.error === "string" ? errBody.error : "CHAT_ERROR",
          mensaje: message,
          statusCode: typeof errBody.statusCode === "number" ? errBody.statusCode : res.status,
          timestamp: new Date().toISOString(),
          path,
        });
      }

      // Fallback limpio si el backend respondió JSON síncrono (BufferedJsonObserver o cache idempotente)
      if (contentType.includes("application/json") || !res.body) {
        const json = (await res.json()) as ApiChatResponse;
        if (json.data?.answer) {
          callbacks.onToken?.(json.data.answer);
        }
        callbacks.onComplete?.(json);
        return json;
      }

      reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let fullAnswer = "";
      let finalResponse: ApiChatResponse | null = null;
      let receivedTerminalEvent = false;

      const readChunkWithSignal = () =>
        new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
          let settled = false;

          const cleanup = () => {
            streamController.signal.removeEventListener("abort", onAbort);
          };

          const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            if (timedOut) {
              reject(createStreamTimeoutError());
            } else {
              reject(
                streamController.signal.reason ??
                  new DOMException("The operation was aborted.", "AbortError"),
              );
            }
          };

          if (streamController.signal.aborted) {
            onAbort();
            return;
          }

          streamController.signal.addEventListener("abort", onAbort, { once: true });

          reader!.read().then(
            (result) => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve(result);
            },
            (err) => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(timedOut ? createStreamTimeoutError() : err);
            },
          );
        });

      const processFrame = (rawFrame: string) => {
        const lines = rawFrame.split(/\r?\n/);
        let eventName = "message";
        const dataLines: string[] = [];

        for (const line of lines) {
          if (!line || line.startsWith(":")) continue; // keep-alive ping/comments
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trimStart());
          }
        }

        if (dataLines.length === 0) return;
        const rawData = dataLines.join("\n");
        if (rawData === "[DONE]") {
          receivedTerminalEvent = true;
          return;
        }

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(rawData);
        } catch {
          return;
        }

        if (eventName === "token" && typeof parsed.token === "string") {
          fullAnswer += parsed.token;
          callbacks.onToken?.(parsed.token);
        } else if (eventName === "complete") {
          receivedTerminalEvent = true;
          finalResponse = parsed as unknown as ApiChatResponse;
          callbacks.onComplete?.(finalResponse);
        } else if (eventName === "error") {
          receivedTerminalEvent = true;
          const message =
            typeof parsed.error === "string"
              ? parsed.error
              : "Error en inferencia RAG";
          const statusCode =
            typeof parsed.statusCode === "number" ? parsed.statusCode : 500;
          throw new ApiRequestError({
            message,
            error: "STREAM_ERROR",
            mensaje: message,
            statusCode,
            timestamp: new Date().toISOString(),
            path,
          });
        }
      };

      while (true) {
        resetIdleTimer();
        const { value, done } = await readChunkWithSignal();
        resetIdleTimer();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.search(/\r?\n\r?\n/);
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          const sepMatch = buffer.slice(boundary).match(/^\r?\n\r?\n/);
          buffer = buffer.slice(boundary + (sepMatch ? sepMatch[0].length : 2));
          processFrame(frame);
          boundary = buffer.search(/\r?\n\r?\n/);
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        processFrame(buffer);
      }

      completedCleanly = true;

      if (!receivedTerminalEvent) {
        const err = new Error(
          "La transmisión del chat se interrumpió antes de completarse.",
        ) as Error & { code: string };
        err.code = "STREAM_TRUNCATED";
        throw err;
      }

      if (finalResponse) {
        return finalResponse;
      }

      const fallback: ApiChatResponse = {
        message: "Inferencia exitosa.",
        data: {
          answer: fullAnswer,
        },
      };
      callbacks.onComplete?.(fallback);
      return fallback;
    } finally {
      clearIdleTimer();
      if (callerSignal) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
      if (reader) {
        if (!completedCleanly && typeof reader.cancel === "function") {
          await reader.cancel().catch(() => {});
        }
        reader.releaseLock();
      }
    }
  },

  /** GET /api/rags/:id/sessions — lista sesiones persistentes del usuario (CU08) */
  async listChatSessions(ragId: string): Promise<ApiChatSession[]> {
    const res = await apiRequest<{ data: ApiChatSession[] }>(
      `/rags/${encodeURIComponent(ragId)}/sessions`,
    );
    return res.data || [];
  },

  /** GET /api/rags/:id/sessions/:sessionId/messages — carga historial de una sesión (CU08) */
  async getChatSessionMessages(
    ragId: string,
    sessionId: string,
  ): Promise<{
    session: { id: string; rag_id: string; user_id: string };
    messages: ApiChatHistoryMessage[];
  }> {
    const res = await apiRequest<{
      data: ApiChatHistoryMessage[];
      session: { id: string; rag_id: string; user_id: string };
    }>(
      `/rags/${encodeURIComponent(ragId)}/sessions/${encodeURIComponent(sessionId)}/messages`,
    );
    return {
      session: res.session,
      messages: res.data || [],
    };
  },



  /** GET /api/rags/:id/star */
  async getStarStatus(ragId: string): Promise<{ starred: boolean; stars: number }> {
    const res = await apiRequest<{ data: { starred: boolean; stars: number } }>(`/rags/${encodeURIComponent(ragId)}/star`);
    return res.data;
  },

  /** POST /api/rags/:id/star */
  async toggleStar(ragId: string): Promise<{ starred: boolean; stars: number }> {
    const res = await apiRequest<{ data: { starred: boolean; stars: number } }>(`/rags/${encodeURIComponent(ragId)}/star`, {
      method: "POST",
    });
    return res.data;
  },

  /** GET /api/rags/:id/keys — retorna array de keys */
  async listApiKeys(ragId: string): Promise<RAGApiKey[]> {
    const res = await apiRequest<{ data: RAGApiKey[] }>(`/rags/${encodeURIComponent(ragId)}/keys`);
    return res.data || [];
  },

  /** POST /api/rags/:id/keys — crea una nueva key de consumo MCP */
  async createApiKey(ragId: string): Promise<RAGApiKey> {
    const res = await apiRequest<{ data: RAGApiKey }>(`/rags/${encodeURIComponent(ragId)}/keys`, {
      method: "POST",
    });
    return res.data;
  },

  /** DELETE /api/rags/:id/keys/:keyId */
  async deleteApiKey(ragId: string, keyId: string): Promise<void> {
    await apiRequest<void>(`/rags/${encodeURIComponent(ragId)}/keys/${encodeURIComponent(keyId)}`, {
      method: "DELETE",
    });
  },

  /** GET /api/rags/:id/tasks */
  async getTasks(ragId: string): Promise<any[]> {
    const res = await apiRequest<{ data: any[] }>(`/rags/${encodeURIComponent(ragId)}/tasks`);
    return res.data;
  },

  /**
   * Obtiene la lista de forks de un RAG
   */
  async getForks(id: string): Promise<ApiRagNode[]> {
    try {
      const res = await apiRequest<{ data: ApiRagNode[] }>(`/rags/${id}/forks`);
      return res.data;
    } catch {
      return [];
    }
  },

  /** GET /api/rags/:id/contributions */
  async getContributions(ragId: string): Promise<any[]> {
    const res = await apiRequest<{ data: any[] }>(`/rags/${encodeURIComponent(ragId)}/contributions`);
    return res.data;
  },

  /** POST /api/rags/:id/contributions */
  async submitContribution(ragId: string, taskData: any): Promise<any> {
    const res = await apiRequest<{ data: any }>(`/rags/${encodeURIComponent(ragId)}/contributions`, {
      method: "POST",
      body: taskData,
    });
    return res.data;
  },

  /** PUT /api/rags/:id/questions */
  async updateQuestions(ragId: string, questions: unknown[]): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(ragId)}/questions`, {
      method: "PUT",
      body: { questions },
    });
  },

  /**
   * POST /api/rags/:id/evaluate
   * Encola evaluación RAGAS asíncrona. Retorna jobIds para polling.
   * Body opcional: { evaluationModelId }
   */
  async evaluate(ragId: string, evaluationModelId?: string): Promise<{ jobIds: string[]; status: string; totalJobs: number }> {
    const body = evaluationModelId ? { evaluationModelId } : {};
    const res = await apiRequest<{ data: { jobIds: string[]; status: string; totalJobs: number } }>(
      `/rags/${encodeURIComponent(ragId)}/evaluate`,
      { method: "POST", body }
    );
    return res.data;
  },

  /**
   * GET /api/jobs/:jobId
   * Polling de estado de trabajos asíncronos.
   */
  async getJobStatus(jobId: string): Promise<JobStatusRecord | null> {
    try {
      const res = await apiRequest<{ data: JobStatusRecord }>(`/jobs/${jobId}`);
      return res.data;
    } catch {
      return null;
    }
  },

  /** PATCH /api/rags/:id/license */
  async updateLicense(ragId: string, license: string): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(ragId)}/license`, {
      method: "PATCH",
      body: { license },
    });
  },

  /** GET /api/rags/:id/campaign — campaña activa/programada del RAG (vía backend, T2) */
  async getActiveCampaign(ragId: string): Promise<any | null> {
    const res = await apiRequest<{ data: any | null }>(`/rags/${encodeURIComponent(ragId)}/campaign`);
    return res.data ?? null;
  },

  /** POST /api/campaigns */
  async createCampaign(ragId: string, data: { startDate: string; endDate: string; prizePool: number }): Promise<any> {
    const res = await apiRequest<{ data: any }>("/campaigns", { method: "POST", body: { ragId, ...data } });
    return res.data;
  },

  /** POST /api/campaigns/:id/settle */
  async settleCampaign(campaignId: string, idempotencyKey?: string): Promise<any> {
    const res = await apiRequest<{ data: any }>(
      `/campaigns/${encodeURIComponent(campaignId)}/settle`,
      {
        method: "POST",
        headers: {
          "X-Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
        },
      },
    );
    return res.data;
  },

  /** GET /api/rags/:id/evaluation-models */
  async getEvaluationModels(ragId: string): Promise<EvaluationModelRecord[]> {
    const res = await apiRequest<{ data: EvaluationModelRecord[] }>(`/rags/${encodeURIComponent(ragId)}/evaluation-models`);
    return res.data;
  },

  /** POST /api/rags/:id/evaluation-models */
  async addEvaluationModel(ragId: string, data: { provider: string; modelName: string; apiKey: string }): Promise<EvaluationModelRecord> {
    const res = await apiRequest<{ data: EvaluationModelRecord }>(`/rags/${encodeURIComponent(ragId)}/evaluation-models`, {
      method: "POST",
      body: data,
    });
    return res.data;
  },

  /** DELETE /api/rags/:id/evaluation-models/:modelId */
  async deleteEvaluationModel(ragId: string, modelId: string): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(ragId)}/evaluation-models/${encodeURIComponent(modelId)}`, {
      method: "DELETE",
    });
  },

  /** GET /api/rags/:id/evaluation-results */
  async getEvaluationResults(ragId: string): Promise<any[]> {
    const res = await apiRequest<{ data: any[] }>(`/rags/${encodeURIComponent(ragId)}/evaluation-results`);
    return res.data;
  },

  /**
   * PUT /api/rags/:id/benchmarks
   * Reemplaza todos los test cases del benchmark y elide evaluaciones previas.
   */
  async updateBenchmarks(
    ragId: string,
    testCases: { id: string; question: string; ground_truth: string }[]
  ): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(ragId)}/benchmarks`, {
      method: "PUT",
      body: { testCases },
    });
  },

  /**
   * GET /api/rags/:id/eval-detail/:resultId
   * Retorna el detalle completo (pregunta, ground truth, contexto, respuesta) de una evaluación.
   * Solo accesible por el creador del nodo — el backend realiza ownership check.
   */
  async getEvalDetail(ragId: string, resultId: string): Promise<EvalDetailResult> {
    const res = await apiRequest<{ data: EvalDetailResult }>(
      `/rags/${encodeURIComponent(ragId)}/eval-detail/${encodeURIComponent(resultId)}`
    );
    return res.data;
  },

  async searchCommunityBenchmarks(query: string, excludeId?: string): Promise<CommunityBenchmarkSearchResult[]> {
    const params = new URLSearchParams({ q: query });
    if (excludeId) params.append("excludeId", excludeId);
    const res = await apiRequest<{ data: CommunityBenchmarkSearchResult[] }>(
      `/rags/community/search?${params.toString()}`
    );
    return res.data;
  },

  async importCommunityBenchmark(ragId: string, sourceRagId: string): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(ragId)}/benchmarks/community`, {
      method: "POST",
      body: { sourceRagId },
    });
  },

  async removeCommunityBenchmark(ragId: string, refId: string): Promise<void> {
    await apiRequest(
      `/rags/${encodeURIComponent(ragId)}/benchmarks/community/${encodeURIComponent(refId)}`,
      { method: "DELETE" }
    );
  },

  /** POST /api/rags/:id/prune/apply */
  async applyPruning(ragId: string): Promise<{ deletedNodes: number; appliedAt: string }> {
    const res = await apiRequest<{ data: { deletedNodes: number; appliedAt: string } }>(
      `/rags/${encodeURIComponent(ragId)}/prune/apply`,
      { method: "POST" }
    );
    return res.data;
  },
};

