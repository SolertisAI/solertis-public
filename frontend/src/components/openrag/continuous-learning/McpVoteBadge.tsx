"use client";

/**
 * McpVoteBadge — 👍/👎 + intervalos de confianza para un MCP (vista Técnico).
 * `non_operational` es un dato, no un castigo.
 */

import { Badge } from "@/components/ui/badge";
import type { McpVoteSummary } from "@/types/api";
import { ConfidenceRatio } from "./ConfidenceRatio";

interface McpVoteBadgeProps {
  summary: McpVoteSummary | null | undefined;
}

export function McpVoteBadge({ summary }: McpVoteBadgeProps) {
  if (!summary) {
    return <Badge variant="outline">Sin datos de uso</Badge>;
  }

  if (summary.non_operational) {
    return (
      <Badge variant="secondary" className="gap-2">
        <span>No operativa</span>
        <ConfidenceRatio likes={summary.likes} dislikes={summary.dislikes} />
      </Badge>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      <ConfidenceRatio likes={summary.likes} dislikes={summary.dislikes} ranking />
    </span>
  );
}
