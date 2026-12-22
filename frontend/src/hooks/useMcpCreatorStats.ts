"use client";

import { useQuery } from "@tanstack/react-query";
import { mcpVoteService } from "@/services/mcpVoteService";

const STALE_TIME = 60 * 1000;

/** Estadísticas del creador de un MCP (solo si es el propietario). */
export function useMcpCreatorStats(mcpId: string, isCreator: boolean) {
  return useQuery({
    queryKey: ["mcp-creator-stats", mcpId],
    queryFn: () => mcpVoteService.creatorStats(mcpId),
    enabled: !!mcpId && isCreator,
    staleTime: STALE_TIME,
    retry: false,
  });
}
