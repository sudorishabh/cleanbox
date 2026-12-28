"use client";

import { useEffect, useMemo, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { useShallow } from "zustand/react/shallow";
import { AccountDot } from "@/components/common/account-dot";
import { ErrorBanner } from "@/components/common/states";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAsync } from "@/hooks/use-async";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { BOARD_COLUMNS, type BoardColumn as Column, type FollowUp, type Thread } from "@/lib/types";
import { followUpService } from "@/services";
import { useAccountStore } from "@/stores/account-store";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";
import { BoardCardBody } from "./board-card";
import { BoardColumn } from "./board-column";

const BOARD_FILTER = { statuses: [...BOARD_COLUMNS] };

const isColumn = (id: unknown): id is Column => BOARD_COLUMNS.includes(id as Column);

/** Mouse uses the pointer position; keyboard has no pointer, so fall back to overlap. */
const collisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

/** ←/→ jump a whole column instead of nudging the card 25px at a time. */
const columnKeyboardCoordinates: KeyboardCoordinateGetter = (event, { context, currentCoordinates }) => {
  const direction = event.code === "ArrowRight" ? 1 : event.code === "ArrowLeft" ? -1 : 0;
  const { collisionRect, droppableRects, droppableContainers } = context;
  if (!direction || !collisionRect) return undefined;
  event.preventDefault();

  const center = collisionRect.left + collisionRect.width / 2;
  const rects = droppableContainers
    .getEnabled()
    .map((c) => droppableRects.get(c.id))
    .filter((r) => r !== undefined)
    .sort((a, b) => a.left - b.left);
  const target =
    direction > 0 ? rects.find((r) => r.left > center) : rects.findLast((r) => r.left + r.width < center);
  if (!target) return currentCoordinates;
  return { x: target.left + (target.width - collisionRect.width) / 2, y: currentCoordinates.y };
};

function sortColumn(column: Column, threads: Thread[], followUps: Map<string, FollowUp>) {
  const due = (t: Thread) => followUps.get(t.id)?.dueAt ?? t.lastMessageAt;
  return [...threads].sort((a, b) => {
    switch (column) {
      case "needs_reply":
        return b.priority.score - a.priority.score || b.lastMessageAt.localeCompare(a.lastMessageAt);
      case "waiting":
      case "follow_up_due":
        return due(a).localeCompare(due(b));
      case "done":
        return b.lastMessageAt.localeCompare(a.lastMessageAt);
    }
  });
}

/**
 * The follow-up pipeline as a Kanban board. Columns are action statuses, so
 * moving a card is the same status change as in the inbox, with Undo.
 */
export function FollowUpBoard() {
  const { threads, status, error, loadThreads, filter } = useInboxStore(
    useShallow((s) => ({ threads: s.threads, status: s.status, error: s.error, loadThreads: s.loadThreads, filter: s.filter })),
  );
  const accounts = useAccountStore((s) => s.accounts);
  const categories = useSettingsStore((s) => s.categories);
  const { setStatus } = useThreadActions();
  const followUpList = useAsync(() => followUpService.list(), []);
  const [accountId, setAccountId] = useState("all");
  const [drag, setDrag] = useState<{ id: string; width?: number } | null>(null);

  useEffect(() => {
    void loadThreads(BOARD_FILTER);
  }, [loadThreads]);

  const followUps = useMemo(
    () => new Map((followUpList.data ?? []).filter((f) => f.state !== "resolved").map((f) => [f.threadId, f])),
    [followUpList.data],
  );

  // The inbox store is shared; ignore threads until it holds the board's own query.
  const ready = status === "ready" && filter === BOARD_FILTER;
  const columns = useMemo(() => {
    const visible = threads.filter((t) => accountId === "all" || t.accountId === accountId);
    return Object.fromEntries(
      BOARD_COLUMNS.map((c) => [c, sortColumn(c, visible.filter((t) => t.status === c), followUps)]),
    ) as Record<Column, Thread[]>;
  }, [threads, accountId, followUps]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeyboardCoordinates }),
  );

  const columnName = (id: unknown) =>
    categories.find((c) => c.kind === "status" && c.key === id)?.name ?? "this column";
  const subjectOf = (id: unknown) => threads.find((t) => t.id === id)?.subject ?? "email";

  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Picked up “${subjectOf(active.id)}”. Use the left and right arrow keys to change column, Space to drop, Escape to cancel.`,
    onDragOver: ({ over }) => (over ? `Over ${columnName(over.id)}.` : "Not over a column."),
    onDragEnd: ({ active, over }) =>
      over ? `Moved “${subjectOf(active.id)}” to ${columnName(over.id)}.` : `Dropped “${subjectOf(active.id)}”. It didn't move.`,
    onDragCancel: ({ active }) => `Cancelled. “${subjectOf(active.id)}” stayed where it was.`,
  };

  const move = (threadId: string, to: Column) => {
    const thread = threads.find((t) => t.id === threadId);
    if (thread && thread.status !== to) void setStatus([threadId], to);
  };

  // The preview keeps the width of the card it lifts, whatever the column width.
  const onDragStart = ({ active }: DragStartEvent) =>
    setDrag({ id: String(active.id), width: active.rect.current.initial?.width });
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDrag(null);
    if (over && isColumn(over.id)) move(String(active.id), over.id);
  };

  const dragging = drag ? threads.find((t) => t.id === drag.id) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 pb-3 md:px-6">
        <p className="text-sm text-muted-foreground">
          Drag a card to change its status, or use its <span className="sr-only">more</span>
          <span aria-hidden>⋯</span> menu.
        </p>
        {accounts.length > 1 && (
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={accountId}
            onValueChange={(v) => v && setAccountId(v)}
            aria-label="Show account"
          >
            <ToggleGroupItem value="all">All accounts</ToggleGroupItem>
            {accounts.map((a) => (
              <ToggleGroupItem key={a.id} value={a.id} className="gap-1.5">
                <AccountDot account={a} />
                {a.displayName}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </div>

      {(status === "error" || followUpList.status === "error") && (
        <ErrorBanner
          className="mx-4 mb-3 md:mx-6"
          title="The board didn't load"
          message={error ?? followUpList.error ?? undefined}
          actionLabel="Try again"
          onAction={() => {
            void loadThreads(BOARD_FILTER);
            followUpList.reload();
          }}
        />
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        accessibility={{ announcements }}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDrag(null)}
      >
        <div className="flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-4 md:px-6 lg:grid lg:grid-cols-4 lg:overflow-x-visible">
          {BOARD_COLUMNS.map((c) => (
            <BoardColumn
              key={c}
              column={c}
              threads={columns[c]}
              followUps={followUps}
              loading={!ready && status !== "error"}
              onMove={move}
            />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragging && (
            <div
              style={{ width: drag?.width }}
              className="pointer-events-none rotate-1 rounded-lg border bg-card p-3 shadow-lg"
            >
              <BoardCardBody
                thread={dragging}
                column={dragging.status as Column}
                followUp={followUps.get(dragging.id)}
                onMove={() => {}}
              />
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
