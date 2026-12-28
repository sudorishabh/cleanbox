"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { STATUS_DEFAULTS, TYPE_DEFAULTS } from "@/lib/categories";
import { describeSnooze } from "@/lib/snooze";
import type { ActionStatus, EmailType, ID, Thread, ThreadPatch } from "@/lib/types";
import { followUpService } from "@/services";
import { useInboxStore } from "@/stores/inbox-store";

const plural = (n: number) => (n === 1 ? "1 email" : `${n} emails`);

/**
 * Every thread action goes through here so the list, the reading pane, the
 * command palette and keyboard shortcuts behave identically, including Undo.
 */
export function useThreadActions() {
  const applyAction = useInboxStore((s) => s.applyAction);
  const undo = useInboxStore((s) => s.undo);

  const run = useCallback(
    async (ids: ID[], patch: ThreadPatch, message: string, description?: string) => {
      if (!ids.length) return;
      let snapshots: Thread[];
      try {
        snapshots = await applyAction(ids, patch);
      } catch (e) {
        toast.error("That change wasn't saved", { description: e instanceof Error ? e.message : "Try again." });
        return;
      }
      toast.success(message, {
        description,
        action: {
          label: "Undo",
          onClick: () => {
            void undo(snapshots).then(() => toast("Undone", { duration: 2000 }));
          },
        },
      });
    },
    [applyAction, undo],
  );

  return {
    markDone: (ids: ID[]) => run(ids, { status: "done", unread: false }, `Marked ${plural(ids.length)} done`),

    snooze: (ids: ID[], until: Date, note?: string) =>
      run(
        ids,
        { status: "reminder", snoozedUntil: until.toISOString(), reminderNote: note },
        `Snoozed ${plural(ids.length)}`,
        `Back in Reminders ${describeSnooze(until)}`,
      ),

    setStatus: (ids: ID[], status: ActionStatus) =>
      run(ids, { status }, `Moved ${plural(ids.length)} to ${STATUS_DEFAULTS[status].name}`),

    setType: (ids: ID[], type: EmailType | null) =>
      run(ids, { type }, type ? `Recategorized as ${TYPE_DEFAULTS[type].name}` : "Removed type"),

    markSpam: (ids: ID[]) =>
      run(ids, { type: "spam", status: "fyi" }, `Moved ${plural(ids.length)} to Spam`, "Future mail like this will skip your inbox."),

    markUnread: (ids: ID[], unread: boolean) =>
      run(ids, { unread }, unread ? `Marked ${plural(ids.length)} unread` : `Marked ${plural(ids.length)} read`),

    setFollowUp: async (id: ID, days: number) => {
      try {
        await followUpService.create(id, days);
      } catch (e) {
        toast.error("No reminder was set", { description: e instanceof Error ? e.message : "Try again." });
        return;
      }
      await run([id], { status: "waiting" }, `We'll remind you if there's no reply in ${days} ${days === 1 ? "day" : "days"}`);
    },
  };
}

export type ThreadActions = ReturnType<typeof useThreadActions>;
