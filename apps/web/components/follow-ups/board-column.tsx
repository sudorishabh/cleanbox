"use client";

import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { CategoryIcon } from "@/components/common/category-chip";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { STATUS_DEFAULTS } from "@/lib/categories";
import type { BoardColumn as Column, FollowUp, Thread } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useCategory } from "@/stores/settings-store";
import { BoardCard } from "./board-card";

const EMPTY_COPY: Record<Column, string> = {
  needs_reply: "Nobody is waiting on you. Drop a card here to answer it later.",
  waiting: "You're not waiting on anyone right now.",
  follow_up_due: "No one is overdue. Nudges show up here when a reply is late.",
  done: "Finished conversations land here.",
};

/** Done keeps growing, so it starts collapsed to the most recent few. */
const DONE_PREVIEW = 6;

export function BoardColumn({
  column,
  threads,
  followUps,
  loading,
  onMove,
}: {
  column: Column;
  threads: Thread[];
  followUps: Map<string, FollowUp>;
  loading: boolean;
  onMove(threadId: string, to: Column): void;
}) {
  const category = useCategory("status", column);
  const { setNodeRef, isOver, active } = useDroppable({ id: column });
  const [expanded, setExpanded] = useState(false);
  const fromHere = active?.data.current?.column === column;
  const collapsible = column === "done" && threads.length > DONE_PREVIEW;
  const visible = collapsible && !expanded ? threads.slice(0, DONE_PREVIEW) : threads;
  const headingId = `board-${column}`;

  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      className={cn(
        "flex min-h-0 w-[min(19rem,85vw)] shrink-0 snap-start flex-col rounded-xl bg-muted/50 transition-colors lg:w-auto lg:shrink",
        isOver && !fromHere && "bg-accent ring-2 ring-ring/30",
      )}
    >
      <header className="px-3 pt-3 pb-2">
        <h2 id={headingId} className="flex items-center gap-2 text-sm font-semibold">
          <CategoryIcon category={category} />
          {category.name}
          <span className="ml-auto text-xs font-medium text-muted-foreground tabular-nums">
            {loading ? "" : threads.length}
          </span>
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{STATUS_DEFAULTS[column].description}</p>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {loading ? (
          <div className="space-y-2" aria-hidden>
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-24 rounded-lg" />
            ))}
          </div>
        ) : threads.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">
            {EMPTY_COPY[column]}
          </p>
        ) : (
          <ul className="space-y-2">
            {visible.map((t) => (
              <BoardCard key={t.id} thread={t} column={column} followUp={followUps.get(t.id)} onMove={onMove} />
            ))}
          </ul>
        )}
        {collapsible && (
          <Button variant="ghost" size="sm" className="mt-1 w-full text-muted-foreground" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Show fewer" : `Show all ${threads.length}`}
          </Button>
        )}
      </div>
    </section>
  );
}
