"use client";

/**
 * AutoContextCapturePanel — toggle «Captura automática» (Zona de Peligro).
 * Default OFF (E1 requiere activación explícita del propietario).
 */

import { useUtilityConfig } from "@/hooks/useUtilityConfig";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";

export function AutoContextCapturePanel({ ragId }: { ragId: string }) {
  const { config, update } = useUtilityConfig(ragId);
  const enabled = config.data?.autoCaptureEnabled ?? false;

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor="auto-capture">Captura automática</Label>
        <p className="text-xs text-muted-foreground">
          Extrae enunciados nuevos de las sesiones (E1). Los datos capturados se
          marcan como «no verificados» hasta validación independiente.
        </p>
      </div>
      <Switch
        id="auto-capture"
        checked={enabled}
        disabled={update.isPending || config.isLoading}
        onCheckedChange={(v) => update.mutate({ autoCaptureEnabled: v })}
      />
    </div>
  );
}
