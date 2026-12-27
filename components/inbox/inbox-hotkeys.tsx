"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { SNOOZE_PRESETS } from "@/lib/snooze";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { useInboxFilter } from "@/hooks/use-inbox-filter";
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
  const { threadHref, listHref, threadId } = useInboxFilter();
  const actions = useThreadActions();
  const openComposer = useUiStore((s) => s.openComposer);

  const targets = () => {
    const { selectedIds, focusedId } = useInboxStore.getState();
    if (selectedIds.length) return selectedIds;
    const id = threadId ?? focusedId;
    return id ? [id] : [];
  };

  const move = (delta: 1 | -1) => {
    const { threads, focusedId, setFocused } = useInboxStore.getState();
    if (!threads.length) return;
    const current = threads.findIndex((t) => t.id === (threadId ?? focusedId));
    const next = threads[Math.min(threads.length - 1, Math.max(0, current + delta))] ?? threads[0];
    setFocused(next.id);
    // When reading, j/k step through emails like Superhuman.
    if (threadId) router.replace(threadHref(next.id), { scroll: false });
  };

  /** After an email leaves the list, keep reading the next one. */
  const advanceAfter = (ids: string[]) => {
    if (!threadId || !ids.includes(threadId)) return;
    const { threads } = useInboxStore.getState();
    const index = threads.findIndex((t) => t.id === threadId);
    const remaining = (t: { id: string }) => !ids.includes(t.id);
    const next =
      threads.slice(index + 1).find(remaining) ?? threads.slice(0, index).reverse().find(remaining);
    router.replace(next ? threadHref(next.id) : listHref, { scroll: false });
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
      const thread = useInboxStore.getState().threads.find((t) => t.id === id) ?? useInboxStore.getState().activeThread;
      if (!thread) return toast("Open an email to reply");
      const last = thread.messages[thread.messages.length - 1];
      openComposer({
        mode: "reply",
        threadId: thread.id,
        accountId: thread.accountId,
        to: last.isFromMe ? last.to.map((p) => p.email).join(", ") : last.from.email,
        subject: thread.subject.startsWith("Re:") ? thread.subject : `Re: ${thread.subject}`,
      });
    },
    escape: () => {
      const { selectedIds, clearSelection } = useInboxStore.getState();
      if (selectedIds.length) clearSelection();
      else if (threadId) router.push(listHref, { scroll: false });
    },
  });

  return null;
}
