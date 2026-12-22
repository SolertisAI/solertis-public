"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { utilityService } from "@/services/utilityService";
import type { UtilityConfig } from "@/types/api";

const STALE_TIME = 60 * 1000;

/** Toggles y parámetros del módulo por nodo (owner). */
export function useUtilityConfig(ragId: string) {
  const qc = useQueryClient();
  const key = ["utility-config", ragId];

  const config = useQuery({
    queryKey: key,
    queryFn: () => utilityService.getConfig(ragId),
    enabled: !!ragId,
    staleTime: STALE_TIME,
    retry: false,
  });

  const update = useMutation({
    mutationFn: (updates: Partial<UtilityConfig>) => utilityService.updateConfig(ragId, updates),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { config, update };
}
