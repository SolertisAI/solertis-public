"use client";

/**
 * UtilityJudgePanel — toggle «Juez de utilidad» (Zona de Peligro).
 */

import { useUtilityConfig } from "@/hooks/useUtilityConfig";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";

export function UtilityJudgePanel({ ragId }: { ragId: string }) {
  const { config, update } = useUtilityConfig(ragId);
  const enabled = config.data?.utilityJudgeEnabled ?? true;

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor="utility-judge">Juez de utilidad</Label>
        <p className="text-xs text-muted-foreground">
          Emite veredictos muestreados (~{Math.round((config.data?.utilitySamplingRate ?? 0.2) * 100)}%)
          con un LLM barato para corroborar la utilidad de los datos.
        </p>
      </div>
      <Switch
        id="utility-judge"
        checked={enabled}
        disabled={update.isPending || config.isLoading}
        onCheckedChange={(v) => update.mutate({ utilityJudgeEnabled: v })}
      />
    </div>
  );
}
