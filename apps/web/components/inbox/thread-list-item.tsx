"use client";

import { memo } from "react";
import Link from "next/link";
import { Paperclip, Star } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { AccountDot } from "@/components/common/account-dot";
import { LabelChip, StatusChip, TypeChip } from "@/components/common/category-chip";
import { PriorityIndicator } from "@/components/common/priority-indicator";
import { ListTime } from "@/components/common/time";
import type { Thread } from "@/lib/types";
import { cn } from "@/lib/utils";

/** "Me → Marcus" when you sent the last message, otherwise the distinct senders. */
export function senderLine(thread: Thread) {
  const last = thread.messages[thread.messages.length - 1];
  if (last.isFromMe) return `To: ${last.to.map((p) => p.name.split(" ")[0]).join(", ") || "me"}`;
  const senders = [...new Set(thread.messages.filter((m) => !m.isFromMe).map((m) => m.from.name))];
  return senders.length > 2
    ? `${senders.slice(-2).map((n) => n.split(" ")[0]).join(", ")} +${senders.length - 2}`
    : senders.join(", ");
}

interface Props {
  thread: Thread;
  href: string;
  active: boolean;
  focused: boolean;
  selected: boolean;
  selectionMode: boolean;
  onToggleSelect: (id: string) => void;
}

export const ThreadListItem = memo(function ThreadListItem({
  thread,
  href,
  active,
  focused,
  selected,
  selectionMode,
  onToggleSelect,
}: Props) {
  const isVip = thread.participants.some((p) => p.isVip);
  return (
    <li
      data-thread-id={thread.id}
      className={cn(
        "group relative flex gap-2 border-b pr-3 pl-2 transition-colors hover:bg-accent/60",
        active && "bg-accent",
        selected && "bg-primary/[0.06] dark:bg-primary/10",
        focused && !active && "ring-1 ring-ring/40 ring-inset",
      )}
    >
      {thread.unread && <span aria-hidden className="absolute top-3 left-0.5 h-5 w-[3px] rounded-full bg-primary" />}
      <div className="flex w-6 shrink-0 justify-center pt-3">
        <Checkbox
          checked={selected}
          onCheckedChange={() => onToggleSelect(thread.id)}
          aria-label={`Select “${thread.subject}”`}
          className={cn(
            "transition-opacity",
            !selectionMode && !selected && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
          )}
        />
      </div>
      <Link
        href={href}
        scroll={false}
        aria-current={active ? "true" : undefined}
        className="min-w-0 flex-1 rounded-sm py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex items-center gap-2">
          <AccountDot accountId={thread.accountId} />
          <span className={cn("min-w-0 truncate text-sm", thread.unread ? "font-semibold" : "text-foreground/80")}>
            {senderLine(thread)}
          </span>
          {thread.messages.length > 1 && (
            <span className="text-xs text-muted-foreground tabular-nums">{thread.messages.length}</span>
          )}
          {isVip && <Star aria-label="VIP sender" className="size-3 shrink-0 fill-amber-400 text-amber-400" />}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {thread.hasAttachments && <Paperclip aria-label="Has attachment" className="size-3.5 text-muted-foreground" />}
            <PriorityIndicator priority={thread.priority} />
            <ListTime iso={thread.lastMessageAt} className="w-16 text-right text-xs text-muted-foreground tabular-nums" />
          </span>
        </div>
        <p className={cn("mt-0.5 truncate text-sm", thread.unread ? "font-medium" : "text-foreground/90")}>
          {thread.subject}
        </p>
        <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{thread.snippet}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <StatusChip status={thread.status} />
          {thread.type && <TypeChip type={thread.type} />}
          {thread.labelIds.map((id) => (
            <LabelChip key={id} labelId={id} />
          ))}
        </div>
      </Link>
    </li>
  );
});
