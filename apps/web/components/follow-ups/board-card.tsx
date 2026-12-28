"use client";

import Link from "next/link";
import { useDraggable } from "@dnd-kit/core";
import { GripVertical, MoreHorizontal, Send } from "lucide-react";
import { AccountDot } from "@/components/common/account-dot";
import { AiBadge } from "@/components/common/ai";
import { PriorityIndicator } from "@/components/common/priority-indicator";
import { RelativeTime, TimeSince } from "@/components/common/time";
import { senderLine } from "@/components/inbox/thread-list-item";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { replyDraft } from "@/lib/compose";
import { BOARD_COLUMNS, type BoardColumn, type FollowUp, type Thread } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";

interface BoardCardProps {
  thread: Thread;
  column: BoardColumn;
  followUp?: FollowUp;
  onMove(threadId: string, to: BoardColumn): void;
}

/** One line of context that changes with the column the card sits in. */
function CardContext({ thread, column, followUp }: Omit<BoardCardProps, "onMove">) {
  if (column === "follow_up_due" && followUp) {
    return (
      <>
        {followUp.waitingOn.name} hasn&apos;t replied in <TimeSince iso={followUp.createdAt} />
      </>
    );
  }
  if (column === "waiting" && followUp) {
    return (
      <>
        Waiting on {followUp.waitingOn.name}, reminder <RelativeTime iso={followUp.dueAt} />
      </>
    );
  }
  const verb = column === "needs_reply" ? "Received" : column === "done" ? "Last activity" : "Sent";
  return (
    <>
      {verb} <RelativeTime iso={thread.lastMessageAt} />
    </>
  );
}

function MoveMenu({ thread, column, onMove }: Pick<BoardCardProps, "thread" | "column" | "onMove">) {
  const categories = useSettingsStore((s) => s.categories);
  const nameOf = (c: BoardColumn) => categories.find((x) => x.kind === "status" && x.key === c)?.name ?? c;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Move “${thread.subject}”`} className="text-muted-foreground">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Move to</DropdownMenuLabel>
        {BOARD_COLUMNS.filter((c) => c !== column).map((c) => (
          <DropdownMenuItem key={c} onSelect={() => onMove(thread.id, c)}>
            {nameOf(c)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The card body, shared by the in-column card and the drag preview. */
export function BoardCardBody({
  thread,
  column,
  followUp,
  onMove,
  handle,
}: BoardCardProps & { handle?: React.ReactNode }) {
  const openComposer = useUiStore((s) => s.openComposer);
  const done = column === "done";

  return (
    <>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {handle}
        <AccountDot accountId={thread.accountId} />
        <span className={cn("min-w-0 flex-1 truncate", thread.unread && "font-semibold text-foreground")}>
          {senderLine(thread)}
        </span>
        {!done && <PriorityIndicator priority={thread.priority} />}
        <MoveMenu thread={thread} column={column} onMove={onMove} />
      </div>
      <Link
        href={`/inbox/${thread.id}?status=${column}`}
        className={cn(
          "mt-1 line-clamp-2 text-sm leading-snug font-medium hover:underline",
          done && "text-muted-foreground",
        )}
      >
        {thread.subject}
      </Link>
      <p className="mt-1.5 truncate text-xs text-muted-foreground">
        <CardContext thread={thread} column={column} followUp={followUp} />
      </p>
      {column === "follow_up_due" && followUp?.suggestedNudge && (
        <div className="mt-2.5 flex items-center justify-between gap-2 border-t pt-2.5">
          <AiBadge label="Nudge drafted" />
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              openComposer({
                ...replyDraft(thread, followUp.suggestedNudge ?? "", true),
                mode: "nudge",
                to: followUp.waitingOn.email,
              })
            }
          >
            <Send /> Review nudge
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * A draggable thread card. Mouse and touch drag from anywhere on the card;
 * keyboard users focus the grip and press Space, then ←/→ to change column.
 */
export function BoardCard(props: BoardCardProps) {
  const { thread } = props;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: thread.id,
    data: { column: props.column },
  });

  return (
    <li
      ref={setNodeRef}
      {...listeners}
      className={cn(
        "rounded-lg border bg-card p-3 shadow-xs transition-[opacity,box-shadow] select-none",
        "hover:shadow-sm has-focus-visible:ring-2 has-focus-visible:ring-ring/40",
        isDragging && "opacity-40",
      )}
    >
      <BoardCardBody
        {...props}
        handle={
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            aria-label={`Drag “${thread.subject}”`}
            className="-ml-1 cursor-grab rounded-sm text-muted-foreground/60 hover:text-foreground active:cursor-grabbing"
          >
            <GripVertical className="size-3.5" />
          </button>
        }
      />
    </li>
  );
}
