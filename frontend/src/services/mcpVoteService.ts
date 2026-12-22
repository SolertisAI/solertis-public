/**
 * SOLERTIS — MCP votes service.
 *
 * Votos MCP (agregados community, propios, estadísticas del creador).
 * Contrato: docs/continuous-learning-acquisition-technical/02-frontend.md.
 */

import { apiRequest } from "./apiClient";
import type { ApiMcpCreatorStats } from "@/types/api";

export const mcpVoteService = {
  /** GET /api/mcp/:id/creator-stats — estadísticas del creador (solo owner). */
  async creatorStats(mcpId: string): Promise<ApiMcpCreatorStats> {
    const res = await apiRequest<{ data: ApiMcpCreatorStats }>(
      `/mcp/${encodeURIComponent(mcpId)}/creator-stats`
    );
    return res.data;
  },
};
