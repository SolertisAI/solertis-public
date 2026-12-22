/**
 * SOLERTIS — Contribution service.
 *
 * Sends RLHF answers to the backend. Each call persists the question, the
 * answer and the contributor id (extracted from the JWT on the server).
 *
 * Route design: contributions are nested under the RAG resource so the
 * backend can enforce Gatekeeping (only `evaluator` / `provider` roles can
 * submit) and attribute them to the right RagNode.
 *
 *   POST /api/rags/:id/contributions
 *   GET  /api/rags/:id/contributions
 */

import { apiRequest } from "./apiClient";
import type { ApiContribution } from "@/types/api";

export interface ContributionInput {
  question_id: string;
  question: string;
  answer: string;
}

export const contributionService = {
  /** GET /api/rags/:id/tasks — list available tasks for this RAG. */
  async getTasks(ragId: string): Promise<any> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/tasks`, {
      method: "GET",
    });
  },

  /** POST /api/rags/:id/contributions — bulk submit. */
  async submit(
    ragId: string,
    contributions: ContributionInput[],
  ): Promise<{ created: ApiContribution[]; total: number }> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/contributions`, {
      method: "POST",
      body: { contributions },
    });
  },

  /** GET /api/rags/:id/contributions — list (filterable by status). */
  async list(
    ragId: string,
    filters?: { status?: "pending" | "approved" | "rejected" },
  ): Promise<{ contributions: ApiContribution[]; total: number }> {
    return apiRequest(`/rags/${encodeURIComponent(ragId)}/contributions`, {
      query: filters,
    });
  },
};
