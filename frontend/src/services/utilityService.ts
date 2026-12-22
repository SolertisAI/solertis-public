/**
 * SOLERTIS — Utility (Continuous Learning Acquisition) service.
 *
 * Panel de utilidad, decisiones, configuración del módulo, cola de pendientes,
 * votos MCP adjuntos y feedback del Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/02-frontend.md.
 */

import { apiRequest, generateIdempotencyKey } from "./apiClient";
import type {
  ApiPendingQueue,
  ApiUtilityDecision,
  ApiUtilityPanel,
  UtilityConfig,
} from "@/types/api";

export const utilityService = {
  // ── Panel de utilidad (owner) ──────────────────────────────────────────────
  async getPanel(ragId: string): Promise<ApiUtilityPanel> {
    const res = await apiRequest<{ data: ApiUtilityPanel }>(
      `/rags/${encodeURIComponent(ragId)}/utility`
    );
    return res.data;
  },

  async getDecisions(ragId: string): Promise<ApiUtilityDecision[]> {
    const res = await apiRequest<{ data: ApiUtilityDecision[] }>(
      `/rags/${encodeURIComponent(ragId)}/utility/decisions`
    );
    return res.data;
  },

  async approveSuggestion(
    ragId: string,
    decisionId: string,
    idempotencyKey?: string,
  ): Promise<ApiUtilityDecision> {
    const res = await apiRequest<{ data: ApiUtilityDecision }>(
      `/rags/${encodeURIComponent(ragId)}/utility/approve`,
      {
        method: "POST",
        body: { decisionId },
        headers: {
          "X-Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
        },
      },
    );
    return res.data;
  },

  async applyPrune(
    ragId: string,
    decisionId: string,
    idempotencyKey?: string,
  ): Promise<ApiUtilityDecision> {
    const res = await apiRequest<{ data: ApiUtilityDecision }>(
      `/rags/${encodeURIComponent(ragId)}/utility/prune/apply`,
      {
        method: "POST",
        body: { decisionId },
        headers: {
          "X-Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
        },
      },
    );
    return res.data;
  },

  async undo(
    ragId: string,
    decisionId: string,
    idempotencyKey?: string,
  ): Promise<ApiUtilityDecision> {
    const res = await apiRequest<{ data: ApiUtilityDecision }>(
      `/rags/${encodeURIComponent(ragId)}/utility/undo`,
      {
        method: "POST",
        body: { decisionId },
        headers: {
          "X-Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
        },
      },
    );
    return res.data;
  },

  // ── Configuración del módulo (owner) ───────────────────────────────────────
  async getConfig(ragId: string): Promise<UtilityConfig> {
    const res = await apiRequest<{ data: UtilityConfig }>(
      `/rags/${encodeURIComponent(ragId)}/utility-config`
    );
    return res.data;
  },

  async updateConfig(ragId: string, updates: Partial<UtilityConfig>): Promise<UtilityConfig> {
    const res = await apiRequest<{ data: UtilityConfig }>(
      `/rags/${encodeURIComponent(ragId)}/utility-config`,
      { method: "PATCH", body: updates }
    );
    return res.data;
  },

  // ── Cola de pendientes (owner) ─────────────────────────────────────────────
  async getPending(ragId: string): Promise<ApiPendingQueue> {
    const res = await apiRequest<{ data: ApiPendingQueue }>(
      `/rags/${encodeURIComponent(ragId)}/pending`
    );
    return res.data;
  },

  async promotePending(ragId: string, pendingId: string): Promise<void> {
    await apiRequest(
      `/rags/${encodeURIComponent(ragId)}/pending/${encodeURIComponent(pendingId)}/promote`,
      { method: "POST" }
    );
  },

  async discardPending(ragId: string, pendingId: string): Promise<void> {
    await apiRequest(
      `/rags/${encodeURIComponent(ragId)}/pending/${encodeURIComponent(pendingId)}/discard`,
      { method: "POST" }
    );
  },

  // ── Feedback explícito + autoreporte (auth) ────────────────────────────────
  async submitFeedback(ragId: string, messageId: string, helpful: boolean): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(ragId)}/feedback`, {
      method: "POST",
      body: { messageId, helpful },
    });
  },

  async submitReport(ragId: string, itemId: string, polarity: "positive" | "negative"): Promise<void> {
    await apiRequest(`/rags/${encodeURIComponent(ragId)}/report`, {
      method: "POST",
      body: { itemId, polarity },
    });
  },
};
