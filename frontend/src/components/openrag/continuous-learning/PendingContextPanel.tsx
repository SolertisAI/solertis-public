"use client";

/**
 * PendingContextPanel — cola de pendientes (E1/E2) del propietario.
 * Promover/descartar enunciados capturados como `untested`.
 */

import { usePendingContext } from "@/hooks/usePendingContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function PendingContextPanel({ ragId }: { ragId: string }) {
  const { queue, promote, discard } = usePendingContext(ragId);

  const items = queue.data?.items ?? [];
  const caps = queue.data?.caps;
  const captureEnabled = queue.data?.captureEnabled ?? false;

  if (queue.isLoading) {
    return <p className="text-sm text-muted-foreground">Cargando cola de pendientes…</p>;
  }

  if (queue.isError) {
    return <p className="text-sm text-destructive">No se pudo cargar la cola de pendientes.</p>;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Contexto pendiente</CardTitle>
        <CardDescription>
          {caps ? `${items.length}/${caps.maxPending} · TTL ${caps.ttlDays} días` : "Enunciados capturados, aún sin verificar."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!captureEnabled && (
          <p className="text-sm text-muted-foreground">
            La captura automática está desactivada. Actívala en «Captura automática» para alimentar esta cola.
          </p>
        )}

        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No hay pendientes.</p>
        ) : (
          <ul className="space-y-3">
            {items.map((item) => (
              <li key={item.id} className="rounded-md border p-3">
                <p className="text-sm">{item.content}</p>
                <div className="mt-2 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline">{item.lifecycle}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {item.age_days}d · {item.provenance.origin}
                    </span>
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={promote.isPending}
                      onClick={() => promote.mutate(item.id)}
                    >
                      Promover
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={discard.isPending}
                      onClick={() => discard.mutate(item.id)}
                    >
                      Descartar
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
