"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { utilityService } from "@/services/utilityService";

const STALE_TIME = 60 * 1000;

/** Cola de pendientes (E1/E2) + promover/descartar. */
export function usePendingContext(ragId: string) {
  const qc = useQueryClient();
  const key = ["pending-context", ragId];

  const queue = useQuery({
    queryKey: key,
    queryFn: () => utilityService.getPending(ragId),
    enabled: !!ragId,
    staleTime: STALE_TIME,
    retry: false,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: key });

  const promote = useMutation({
    mutationFn: (pendingId: string) => utilityService.promotePending(ragId, pendingId),
    onSuccess: invalidate,
  });

  const discard = useMutation({
    mutationFn: (pendingId: string) => utilityService.discardPending(ragId, pendingId),
    onSuccess: invalidate,
  });

  return { queue, promote, discard };
}
