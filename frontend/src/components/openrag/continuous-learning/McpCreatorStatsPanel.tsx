"use client";

/**
 * McpCreatorStatsPanel — panel del creador de un MCP (agregados + tendencia 30d,
 * sin desglose por usuario). Se revela solo si es el propietario.
 */

import { useMcpCreatorStats } from "@/hooks/useMcpCreatorStats";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfidenceRatio } from "./ConfidenceRatio";

interface McpCreatorStatsPanelProps {
  mcpId: string;
  isCreator: boolean;
}

export function McpCreatorStatsPanel({ mcpId, isCreator }: McpCreatorStatsPanelProps) {
  const { data, isLoading, isError } = useMcpCreatorStats(mcpId, isCreator);

  if (!isCreator) return null;
  if (isLoading) return <p className="text-sm text-muted-foreground">Cargando estadísticas…</p>;
  if (isError || !data) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Estadísticas de tu MCP</CardTitle>
        <CardDescription>Agregados de votos (sin desglose por usuario).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between">
          <ConfidenceRatio likes={data.likes} dislikes={data.dislikes} ranking />
          {data.non_operational && <Badge variant="outline">No operativa</Badge>}
        </div>

        <div className="grid grid-cols-3 gap-2 text-center text-sm">
          <div className="rounded-md border p-2">
            <p className="text-lg font-semibold tabular-nums">{data.likes}</p>
            <p className="text-xs text-muted-foreground">Útiles (total)</p>
          </div>
          <div className="rounded-md border p-2">
            <p className="text-lg font-semibold tabular-nums">{data.dislikes}</p>
            <p className="text-xs text-muted-foreground">No útiles (total)</p>
          </div>
          <div className="rounded-md border p-2">
            <p className="text-lg font-semibold tabular-nums">{data.trend_30d.total_votes}</p>
            <p className="text-xs text-muted-foreground">Votos (30d)</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
