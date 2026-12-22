"use client";

import { useQuery } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";
import { ApiRequestError } from "@/services/apiClient";
import { useAuth } from "@/context/AuthContext";

export function useContributions(ragId: string) {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["rag", ragId, "contributions"],
    queryFn: () => ragService.getContributions(ragId),
    enabled: Boolean(ragId) && Boolean(user),
    staleTime: 2 * 60 * 1000,
    placeholderData: [],
    retry: (failureCount, error) => {
      if (error instanceof ApiRequestError && (error.statusCode === 401 || error.statusCode === 403)) {
        return false;
      }
      return failureCount < 2;
    },
  });
}
