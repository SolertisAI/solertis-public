"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { ragService } from "@/services/ragService";
import { ApiRequestError } from "@/services/apiClient";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { toast } from "sonner";

export function useStarStatus(
  ragId: string,
  initialStars: number,
  onStarToggleParam?: (ragId: string, starred: boolean, newStars: number) => void,
) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { requireAuth } = useGuestGuard();

  const { data, isLoading } = useQuery({
    queryKey: ["rag", ragId, "star-status"],
    queryFn: () => ragService.getStarStatus(ragId),
    enabled: Boolean(ragId) && Boolean(user),
    staleTime: 0,
    placeholderData: { starred: false, stars: initialStars },
    retry: (failureCount, error) => {
      if (error instanceof ApiRequestError && (error.statusCode === 401 || error.statusCode === 403)) {
        return false;
      }
      return failureCount < 2;
    },
  });

  const toggleStar = useCallback(async () => {
    // Guarda centralizada: bloquea al invitado ANTES del optimistic update.
    if (!requireAuth("guest.reason.star")) return;

    const previous = queryClient.getQueryData<{ starred: boolean; stars: number }>(["rag", ragId, "star-status"]);
    const optimistic: { starred: boolean; stars: number } = {
      starred: !previous?.starred,
      stars: (previous?.stars ?? initialStars) + (previous?.starred ? -1 : 1),
    };
    queryClient.setQueryData(["rag", ragId, "star-status"], optimistic);
    if (onStarToggleParam) onStarToggleParam(ragId, optimistic.starred, optimistic.stars);
    queryClient.cancelQueries({ queryKey: ["rag", ragId] });
    queryClient.cancelQueries({ queryKey: ["rag", ragId, "star-status"] });

    try {
      await ragService.toggleStar(ragId);
    } catch {
      if (previous) {
        queryClient.setQueryData(["rag", ragId, "star-status"], previous);
        if (onStarToggleParam) onStarToggleParam(ragId, previous.starred, previous.stars);
      } else {
        queryClient.invalidateQueries({ queryKey: ["rag", ragId, "star-status"] });
      }
      toast.error("Error al actualizar estrella");
    } finally {
      queryClient.invalidateQueries({ queryKey: ["rag", ragId] });
      queryClient.invalidateQueries({ queryKey: ["rag", ragId, "star-status"] });
    }
  }, [queryClient, ragId, initialStars, onStarToggleParam, requireAuth]);

  return {
    starred: data?.starred ?? false,
    starCount: data?.stars ?? initialStars,
    starLoading: isLoading,
    toggleStar,
  };
}
