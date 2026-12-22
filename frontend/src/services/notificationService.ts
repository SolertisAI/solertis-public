/**
 * SOLERTIS — In-App Notification Service (CU04 — Refactor CU04.md).
 *
 * Consume los endpoints de notificaciones persistentes:
 *   GET   /api/notifications
 *   PATCH /api/notifications/:id/read
 *   PATCH /api/notifications/read-all
 */

import { apiRequest } from "./apiClient";
import type { ApiNotification } from "@/types/api";

export interface NotificationListResult {
  notifications: ApiNotification[];
  unreadCount: number;
}

interface RawNotificationResponse {
  data?: ApiNotification[];
  notifications?: ApiNotification[];
  unreadCount?: number;
  unread_count?: number;
}

export const notificationService = {
  /** GET /api/notifications */
  async getNotifications(params?: {
    limit?: number;
    unreadOnly?: boolean;
  }): Promise<NotificationListResult> {
    const res = await apiRequest<RawNotificationResponse>("/notifications", {
      query: {
        limit: params?.limit,
        unreadOnly: params?.unreadOnly,
      },
    });
    const notifications = Array.isArray(res?.data)
      ? res.data
      : Array.isArray(res?.notifications)
        ? res.notifications
        : [];
    const unreadCount =
      typeof res?.unreadCount === "number"
        ? res.unreadCount
        : typeof res?.unread_count === "number"
          ? res.unread_count
          : notifications.filter((n) => !n.read_at).length;

    return { notifications, unreadCount };
  },

  /** PATCH /api/notifications/:id/read */
  async markAsRead(notificationId: string): Promise<ApiNotification | null> {
    const res = await apiRequest<{ data?: ApiNotification }>(
      `/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: "PATCH" },
    );
    return res?.data ?? null;
  },

  /** PATCH /api/notifications/read-all */
  async markAllAsRead(): Promise<void> {
    await apiRequest("/notifications/read-all", { method: "PATCH" });
  },
};
