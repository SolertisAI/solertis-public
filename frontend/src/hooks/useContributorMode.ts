"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { userService } from "@/services/userService";

const STALE_TIME = 60 * 1000;

/** Opt-in de autoreporte (capa 3) del usuario. */
export function useContributorMode() {
  const qc = useQueryClient();
  const key = ["contributor-mode"];

  const mode = useQuery({
    queryKey: key,
    queryFn: () => userService.getReportingOptIn(),
    staleTime: STALE_TIME,
    retry: false,
  });

  const setMode = useMutation({
    mutationFn: (enabled: boolean) => userService.setReportingOptIn(enabled),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { mode, setMode };
}
