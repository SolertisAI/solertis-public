"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  notificationService,
  type NotificationListResult,
} from "@/services/notificationService";

const NOTIFICATIONS_KEY = ["notifications"] as const;
const POLL_INTERVAL_MS = 90_000; // Fase 0: 30s → 90s (reduce ~66% tráfico de fondo)

/**
 * React Query hook para notificaciones in-app (CU04).
 * Realiza polling cada 90s solo cuando el usuario está autenticado (`enabled = true`).
 */
export function useNotifications(enabled = true) {
  const queryClient = useQueryClient();

  const query = useQuery<NotificationListResult>({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: () => notificationService.getNotifications({ limit: 20 }),
    enabled,
    staleTime: 45_000,
    refetchInterval: enabled ? POLL_INTERVAL_MS : false,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const markAsReadMutation = useMutation({
    mutationFn: (id: string) => notificationService.markAsRead(id),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: NOTIFICATIONS_KEY });
      const previous = queryClient.getQueryData<NotificationListResult>(NOTIFICATIONS_KEY);
      if (previous) {
        const now = new Date().toISOString();
        const updated = previous.notifications.map((n) =>
          n.id === id && !n.read_at ? { ...n, read_at: now } : n,
        );
        queryClient.setQueryData<NotificationListResult>(NOTIFICATIONS_KEY, {
          notifications: updated,
          unreadCount: updated.filter((n) => !n.read_at).length,
        });
      }
      return { previous };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(NOTIFICATIONS_KEY, ctx.previous);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    },
  });

  const markAllAsReadMutation = useMutation({
    mutationFn: () => notificationService.markAllAsRead(),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: NOTIFICATIONS_KEY });
      const previous = queryClient.getQueryData<NotificationListResult>(NOTIFICATIONS_KEY);
      if (previous) {
        const now = new Date().toISOString();
        const updated = previous.notifications.map((n) =>
          n.read_at ? n : { ...n, read_at: now },
        );
        queryClient.setQueryData<NotificationListResult>(NOTIFICATIONS_KEY, {
          notifications: updated,
          unreadCount: 0,
        });
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(NOTIFICATIONS_KEY, ctx.previous);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    },
  });

  return {
    notifications: query.data?.notifications ?? [],
    unreadCount: query.data?.unreadCount ?? 0,
    isLoading: query.isLoading,
    refetch: query.refetch,
    markAsRead: markAsReadMutation.mutate,
    markAllAsRead: markAllAsReadMutation.mutate,
    isMarkingAll: markAllAsReadMutation.isPending,
  };
}
