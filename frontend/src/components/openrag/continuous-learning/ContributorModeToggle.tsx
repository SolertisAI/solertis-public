"use client";

/**
 * ContributorModeToggle — opt-in de autoreporte (capa 3) en el perfil.
 */

import { useContributorMode } from "@/hooks/useContributorMode";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";

export function ContributorModeToggle() {
  const { mode, setMode } = useContributorMode();
  const enabled = mode.data?.contributorMode ?? false;

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor="contributor-mode">Aporte al aprendizaje continuo</Label>
        <p className="text-xs text-muted-foreground">
          Preferencia opcional para permitir que tus sesiones alimenten el aprendizaje continuo.
          Cualquier usuario puede recibir recompensas por datos confirmados sin importar su perfil.
        </p>
      </div>
      <Switch
        id="contributor-mode"
        checked={enabled}
        disabled={setMode.isPending || mode.isLoading}
        onCheckedChange={(v) => setMode.mutate(v)}
      />
    </div>
  );
}
