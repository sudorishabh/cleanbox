import type { ActivityService, AppNotification, ScheduledSend } from "../types";
import { apiFetch } from "./client";

export const apiActivityService: ActivityService = {
  listNotifications() {
    return apiFetch<{ notifications: AppNotification[]; unreadCount: number }>("/notifications");
  },
  async markNotificationsRead(ids) {
    if (ids.length) await apiFetch("/notifications/read", { method: "POST", body: JSON.stringify({ ids }) });
  },
  listScheduled() {
    return apiFetch<ScheduledSend[]>("/messages/scheduled");
  },
  async cancelScheduled(id) {
    await apiFetch(`/messages/scheduled/${id}`, { method: "DELETE" });
  },
};
