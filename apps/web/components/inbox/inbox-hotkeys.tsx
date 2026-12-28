"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { replyDraft } from "@/lib/compose";
import { SNOOZE_PRESETS } from "@/lib/snooze";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { useInboxFilter } from "@/hooks/use-inbox-filter";
import { useInboxNavigation } from "@/hooks/use-inbox-navigation";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useInboxStore } from "@/stores/inbox-store";
import { useUiStore } from "@/stores/ui-store";

/**
 * Inbox keyboard model: j/k move, Enter opens, e done, s snooze, x select,
 * r reply, Esc closes or clears. Actions apply to the selection if there is
 * one, else to the open email, else to the focused row.
 */
export function InboxHotkeys() {
  const router = useRouter();
  const { threadHref, threadId } = useInboxFilter();
  const { move, advanceAfter, close } = useInboxNavigation();
  const actions = useThreadActions();
  const openComposer = useUiStore((s) => s.openComposer);

  const targets = () => {
    const { selectedIds, focusedId } = useInboxStore.getState();
    if (selectedIds.length) return selectedIds;
    const id = threadId ?? focusedId;
    return id ? [id] : [];
  };

  useHotkeys({
    j: () => move(1),
    k: () => move(-1),
    arrowdown: () => move(1),
    arrowup: () => move(-1),
    enter: () => {
      const { focusedId } = useInboxStore.getState();
      if (focusedId && focusedId !== threadId) router.push(threadHref(focusedId), { scroll: false });
    },
    o: () => {
      const { focusedId } = useInboxStore.getState();
      if (focusedId) router.push(threadHref(focusedId), { scroll: false });
    },
    x: () => {
      const { focusedId, toggleSelected } = useInboxStore.getState();
      if (focusedId) toggleSelected(focusedId);
    },
    e: () => {
      const ids = targets();
      if (!ids.length) return;
      advanceAfter(ids);
      void actions.markDone(ids);
    },
    s: () => {
      const ids = targets();
      if (!ids.length) return;
      advanceAfter(ids);
      void actions.snooze(ids, SNOOZE_PRESETS[1].resolve(new Date()));
    },
    r: () => {
      const [id] = targets();
      const { threads, activeThread } = useInboxStore.getState();
      const thread = threads.find((t) => t.id === id) ?? activeThread;
      if (!thread) return void toast("Open an email to reply");
      openComposer(replyDraft(thread));
    },
    escape: () => {
      const { selectedIds, clearSelection } = useInboxStore.getState();
      if (selectedIds.length) clearSelection();
      else if (threadId) close();
    },
  });

  return null;
}
