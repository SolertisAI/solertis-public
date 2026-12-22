"use client";

/**
 * UtilityLedgerPanel — libro mayor de utilidad del propietario del RAG.
 * Muestra estado benchmark × UX y las sugerencias pendientes de decisión.
 */

import { useUtilityLedger } from "@/hooks/useUtilityLedger";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { DataLifecycle, BenchmarkState } from "@/types/api";

const LIFECYCLE_LABEL: Record<DataLifecycle, string> = {
  untested: "Sin probar",
  flagged: "Marcado",
  confirmed: "Confirmado",
  pruned: "Podado",
};

const BENCHMARK_LABEL: Record<BenchmarkState, string> = {
  "benchmark-useful": "Útil (benchmark)",
  "benchmark-rejected": "Rechazado (benchmark)",
  untested: "Sin benchmark",
};

export function UtilityLedgerPanel({ ragId }: { ragId: string }) {
  const { panel, approve, prune, undo } = useUtilityLedger(ragId);

  const items = panel.data?.items ?? [];
  const decisions = panel.data?.suggested_decisions ?? [];
  const caps = panel.data?.caps;

  if (panel.isLoading) {
    return <p className="text-sm text-muted-foreground">Cargando libro mayor…</p>;
  }

  if (panel.isError) {
    return <p className="text-sm text-destructive">No se pudo cargar el libro mayor.</p>;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Utilidad de los datos</CardTitle>
        <CardDescription>
          {caps ? `Quórum K=${caps.quorumK} · ventana de deshacer ${caps.undoDays} días` : "Análisis de utilidad por dato."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Todavía no hay evidencia de uso. Los datos aparecerán aquí tras las primeras sesiones.
          </p>
        ) : (
          <ul className="divide-y">
            {items.map((item) => (
              <li key={item.data_id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{item.data_id}</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <Badge variant="outline">{LIFECYCLE_LABEL[item.lifecycle]}</Badge>
                    <Badge variant="secondary">{BENCHMARK_LABEL[item.benchmark_state]}</Badge>
                  </div>
                </div>
                <div className="shrink-0 text-right text-xs text-muted-foreground">
                  <p>+{item.positive_evidence} / −{item.negative_evidence}</p>
                  <p>{item.corroborating_users} usuarios</p>
                </div>
              </li>
            ))}
          </ul>
        )}

        {decisions.length > 0 && (
          <div className="border-t pt-4">
            <h4 className="text-sm font-semibold">Sugerencias pendientes</h4>
            <ul className="mt-2 space-y-2">
              {decisions.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 rounded-md border p-2">
                  <div className="min-w-0 text-sm">
                    <p className="truncate font-medium">{d.item_id}</p>
                    <p className="text-xs text-muted-foreground">
                      {d.action === "consolidate" ? "Consolidar" : "Podar"}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    {d.action === "consolidate" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={approve.isPending}
                        onClick={() => approve.mutate(d.id)}
                      >
                        Confirmar
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={prune.isPending}
                        onClick={() => prune.mutate(d.id)}
                      >
                        Podar
                      </Button>
                    )}
                    {d.status === "executed" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={undo.isPending}
                        onClick={() => undo.mutate(d.id)}
                      >
                        Deshacer
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
