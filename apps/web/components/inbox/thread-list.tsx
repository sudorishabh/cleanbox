"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { ErrorBanner, ListSkeleton } from "@/components/common/states";
import { useInboxFilter } from "@/hooks/use-inbox-filter";
import { useInboxStore } from "@/stores/inbox-store";
import { InboxEmpty } from "./inbox-empty";
import { ThreadListItem } from "./thread-list-item";

export function ThreadList() {
  const { filter, setFilter, threadHref, threadId } = useInboxFilter();
  const threads = useInboxStore((s) => s.threads);
  const status = useInboxStore((s) => s.status);
  const error = useInboxStore((s) => s.error);
  const focusedId = useInboxStore((s) => s.focusedId);
  const selectedIds = useInboxStore((s) => s.selectedIds);
  const toggleSelected = useInboxStore((s) => s.toggleSelected);
  const loadThreads = useInboxStore((s) => s.loadThreads);
  const nextCursor = useInboxStore((s) => s.nextCursor);
  const loadingMore = useInboxStore((s) => s.loadingMore);
  const loadMore = useInboxStore((s) => s.loadMore);
  const moreRef = useRef<HTMLLIElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Keep the keyboard cursor in view.
  useEffect(() => {
    if (!focusedId) return;
    listRef.current
      ?.querySelector(`[data-thread-id="${focusedId}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [focusedId]);

  // Load the next page as the end of the list scrolls into view.
  useEffect(() => {
    const el = moreRef.current;
    if (!el || !nextCursor) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void loadMore();
    }, { rootMargin: "400px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [nextCursor, loadMore, status]);

  if (status === "loading" || status === "idle") return <ListSkeleton label="Loading emails" />;

  if (status === "error") {
    return (
      <div className="p-4">
        <ErrorBanner title="Couldn't load your emails" message={error ?? undefined} />
        <Button variant="outline" size="sm" className="mt-3" onClick={() => loadThreads(filter)}>
          Try again
        </Button>
      </div>
    );
  }

  if (!threads.length) return <InboxEmpty filter={filter} onClear={() => setFilter({})} />;

  const selectionMode = selectedIds.length > 0;
  return (
    <ul ref={listRef} aria-label="Emails" className="flex-1 overflow-y-auto">
      {threads.map((t) => (
        <ThreadListItem
          key={t.id}
          thread={t}
          href={threadHref(t.id)}
          active={t.id === threadId}
          focused={t.id === focusedId}
          selected={selectedIds.includes(t.id)}
          selectionMode={selectionMode}
          onToggleSelect={toggleSelected}
        />
      ))}
      {nextCursor && (
        <li ref={moreRef} className="flex justify-center p-3">
          <Button variant="ghost" size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading more…" : "Load more"}
          </Button>
        </li>
      )}
    </ul>
  );
}
