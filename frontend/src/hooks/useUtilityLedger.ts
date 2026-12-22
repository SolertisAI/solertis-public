"use client";

import { useState, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "@/services/apiClient";
import { utilityService } from "@/services/utilityService";

const STALE_TIME = 60 * 1000;

/** Panel de utilidad + acciones del propietario (approve/prune/undo) con manejo de 409 Conflict. */
export function useUtilityLedger(ragId: string) {
  const qc = useQueryClient();
  const key = ["utility-ledger", ragId];
  const [conflictError, setConflictError] = useState<string | null>(null);

  const panel = useQuery({
    queryKey: key,
    queryFn: () => utilityService.getPanel(ragId),
    enabled: !!ragId,
    staleTime: STALE_TIME,
    retry: false,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: key });

  const handleMutationError = (err: unknown) => {
    const statusCode =
      err instanceof ApiRequestError
        ? err.statusCode
        : typeof (err as { statusCode?: unknown })?.statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : undefined;
    if (statusCode === 409) {
      setConflictError(
        err instanceof Error && err.message
          ? err.message
          : "Conflicto de versión optimista (409). Se recargó el estado más reciente.",
      );
      invalidate();
    }
  };

  const clearConflictError = useCallback(() => setConflictError(null), []);

  const approve = useMutation({
    mutationFn: (decisionId: string) => utilityService.approveSuggestion(ragId, decisionId),
    onSuccess: () => {
      setConflictError(null);
      invalidate();
    },
    onError: handleMutationError,
  });

  const prune = useMutation({
    mutationFn: (decisionId: string) => utilityService.applyPrune(ragId, decisionId),
    onSuccess: () => {
      setConflictError(null);
      invalidate();
    },
    onError: handleMutationError,
  });

  const undo = useMutation({
    mutationFn: (decisionId: string) => utilityService.undo(ragId, decisionId),
    onSuccess: () => {
      setConflictError(null);
      invalidate();
    },
    onError: handleMutationError,
  });

  return { panel, approve, prune, undo, conflictError, clearConflictError };
}
