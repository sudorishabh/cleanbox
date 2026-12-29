"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { NOTIFICATION_COPY } from "@/lib/notification-copy";
import { emailService, liveService, type LiveEvent } from "@/services";
import { useAccountStore } from "@/stores/account-store";
import { useActivityStore } from "@/stores/activity-store";
import { useInboxStore } from "@/stores/inbox-store";

/** Events arrive in bursts during a sync; one refetch per burst is enough. */
const SETTLE_MS = 400;

/**
 * Keeps the workspace current: a change in Gmail (or another tab) reloads the list, the
 * counts, the open thread, the mailboxes or the notices, whichever the event names.
 */
export function useLiveUpdates() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = new Set<string>();
    const removed = new Set<string>();
    let threads = false;
    let mailboxes = false;
    let notices = false;

    /** Reloads the notices and announces new ones, so a failed send is never missed. */
    async function loadNotices() {
      const activity = useActivityStore.getState();
      const known = new Set(activity.notifications.map((n) => n.id));
      await activity.load().catch(() => {});
      for (const n of useActivityStore.getState().notifications) {
        if (known.has(n.id) || n.readAt) continue;
        const copy = NOTIFICATION_COPY[n.kind];
        toast.error(copy.title, { description: copy.description });
      }
    }

    async function flush() {
      const inbox = useInboxStore.getState();
      if (threads) {
        const active = inbox.activeThread;
        const removedIds = [...removed];
        const reopen = active && changed.has(active.id) && !removed.has(active.id) ? active.id : null;
        if (active && removed.has(active.id)) void inbox.openThread(null);
        void inbox.refreshList(removedIds).catch(() => {});
        void inbox.refreshCounts().catch(() => {});
        if (reopen) {
          const thread = await emailService.getThread(reopen).catch(() => null);
          if (thread && useInboxStore.getState().activeThread?.id === reopen) inbox.replaceThread(thread);
        }
      }
      if (mailboxes) void useAccountStore.getState().load().catch(() => {});
      if (notices) void loadNotices();
      changed.clear();
      removed.clear();
      threads = mailboxes = notices = false;
    }

    const unsubscribe = liveService.subscribe((event: LiveEvent) => {
      if (event.type === "threads.changed") {
        threads = true;
        event.threadIds.forEach((id) => changed.add(id));
        event.removedIds.forEach((id) => removed.add(id));
      } else if (event.type === "mailbox.updated") {
        mailboxes = true;
      } else {
        notices = true;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), SETTLE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);
}
