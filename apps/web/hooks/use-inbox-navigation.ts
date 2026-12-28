"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useInboxStore } from "@/stores/inbox-store";
import { useInboxFilter } from "./use-inbox-filter";

/** Moving through the list, shared by keyboard shortcuts and toolbar buttons. */
export function useInboxNavigation() {
  const router = useRouter();
  const { threadHref, listHref, threadId } = useInboxFilter();

  const move = useCallback(
    (delta: 1 | -1) => {
      const { threads, focusedId, setFocused } = useInboxStore.getState();
      if (!threads.length) return;
      const current = threads.findIndex((t) => t.id === (threadId ?? focusedId));
      const next = threads[Math.min(threads.length - 1, Math.max(0, current + delta))] ?? threads[0];
      setFocused(next.id);
      // While reading, j/k step through emails.
      if (threadId) router.replace(threadHref(next.id), { scroll: false });
    },
    [router, threadHref, threadId],
  );

  /** After the open email leaves the list, show the next one (or the list). */
  const advanceAfter = useCallback(
    (ids: string[]) => {
      if (!threadId || !ids.includes(threadId)) return;
      const { threads } = useInboxStore.getState();
      const index = threads.findIndex((t) => t.id === threadId);
      const remaining = (t: { id: string }) => !ids.includes(t.id);
      const next =
        threads.slice(index + 1).find(remaining) ?? threads.slice(0, index).reverse().find(remaining);
      router.replace(next ? threadHref(next.id) : listHref, { scroll: false });
    },
    [router, threadHref, listHref, threadId],
  );

  const close = useCallback(() => router.push(listHref, { scroll: false }), [router, listHref]);

  return { move, advanceAfter, close, threadId };
}
