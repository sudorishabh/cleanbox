import type { ActivityService, LiveService } from "../types";

/** Sample mail has no server: nothing is scheduled at a provider and nothing arrives live. */
export const mockActivityService: ActivityService = {
  listNotifications: async () => ({ notifications: [], unreadCount: 0 }),
  markNotificationsRead: async () => {},
  listScheduled: async () => [],
  cancelScheduled: async () => {},
};

export const mockLiveService: LiveService = {
  subscribe: () => () => {},
};
