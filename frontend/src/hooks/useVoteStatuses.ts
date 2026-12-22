"use client";

import { useQuery } from "@tanstack/react-query";
import { codeService } from "@/services/codeService";
import { ApiRequestError } from "@/services/apiClient";
import { useAuth } from "@/context/AuthContext";

export function useVoteStatuses(ragId: string) {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["rag", ragId, "vote-statuses"],
    queryFn: () => codeService.getVoteStatuses(ragId),
    enabled: Boolean(ragId) && Boolean(user),
    staleTime: 2 * 60 * 1000,
    retry: (failureCount, error) => {
      if (error instanceof ApiRequestError && (error.statusCode === 401 || error.statusCode === 403)) {
        return false;
      }
      return failureCount < 2;
    },
  });
}
