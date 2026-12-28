"use client";

import { create } from "zustand";
import type { ID } from "@/lib/types";
import { activityService, type AppNotification, type ScheduledSend } from "@/services";

interface ActivityState {
  notifications: AppNotification[];
  unreadCount: number;
  scheduled: ScheduledSend[];
  load(): Promise<void>;
  markAllRead(): Promise<void>;
  /** Cancels a Send later message; its draft stays in the provider's Drafts. */
  cancel(id: ID): Promise<void>;
}

export const useActivityStore = create<ActivityState>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  scheduled: [],

  async load() {
    const [{ notifications, unreadCount }, scheduled] = await Promise.all([
      activityService.listNotifications(),
      activityService.listScheduled(),
    ]);
    set({ notifications, unreadCount, scheduled });
  },

  async markAllRead() {
    const unread = get().notifications.filter((n) => !n.readAt).map((n) => n.id);
    if (!unread.length) return;
    const now = new Date().toISOString();
    set((s) => ({ unreadCount: 0, notifications: s.notifications.map((n) => (n.readAt ? n : { ...n, readAt: now })) }));
    await activityService.markNotificationsRead(unread);
  },

  async cancel(id) {
    await activityService.cancelScheduled(id);
    set((s) => ({ scheduled: s.scheduled.filter((x) => x.id !== id) }));
  },
}));
