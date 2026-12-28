"use client";

import Link from "next/link";
import { format, isSameDay } from "date-fns";
import { CalendarOff, Mail, MapPin, Video } from "lucide-react";
import { AccountDot } from "@/components/common/account-dot";
import { EmptyState } from "@/components/common/states";
import { KIND_META, RSVP_LABEL, isCanceled } from "@/lib/calendar";
import { formatDayLabel } from "@/lib/dates";
import type { Meeting } from "@/lib/types";
import { cn } from "@/lib/utils";
import { describeMeeting } from "./week-view";

function Status({ meeting }: { meeting: Meeting }) {
  if (isCanceled(meeting)) return <span className="text-xs font-medium text-destructive">Canceled</span>;
  if (meeting.change === "reschedule") {
    return <span className="text-xs font-medium text-amber-700 dark:text-amber-300">Moved</span>;
  }
  if (meeting.kind !== "meeting") return null;
  return (
    <span
      className={cn(
        "text-xs",
        meeting.rsvp === "needs_action" ? "font-medium text-rose-700 dark:text-rose-300" : "text-muted-foreground",
      )}
    >
      {RSVP_LABEL[meeting.rsvp]}
    </span>
  );
}

function AgendaRow({ meeting, onSelect }: { meeting: Meeting; onSelect(m: Meeting): void }) {
  const { colors, icon: Icon } = KIND_META[meeting.kind];
  const canceled = isCanceled(meeting);
  return (
    <li className={cn("group flex items-start gap-3 px-4 py-3 hover:bg-muted/40", canceled && "opacity-70")}>
      <time
        dateTime={meeting.start}
        className="w-16 shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums sm:w-20"
      >
        {meeting.allDay ? "All day" : format(new Date(meeting.start), "h:mm a")}
        {!meeting.allDay && <span className="block">{format(new Date(meeting.end), "h:mm a")}</span>}
      </time>
      <span aria-hidden className={cn("mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md", colors.soft)}>
        <Icon className={cn("size-3.5", colors.text)} />
      </span>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => onSelect(meeting)}
          aria-label={describeMeeting(meeting)}
          className={cn("text-left text-sm font-medium hover:underline", canceled && "line-through")}
        >
          {meeting.title}
        </button>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <AccountDot accountId={meeting.accountId} />
            {meeting.organizer.name}
          </span>
          {meeting.location && (
            <span className="flex items-center gap-1">
              <MapPin aria-hidden className="size-3" /> {meeting.location}
            </span>
          )}
          {meeting.joinUrl && (
            <span className="flex items-center gap-1">
              <Video aria-hidden className="size-3" /> Online
            </span>
          )}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Status meeting={meeting} />
        <Link
          href={`/inbox/${meeting.threadId}`}
          className="-m-1.5 flex items-center gap-1 rounded-md p-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          <Mail aria-hidden className="size-3.5 sm:size-3" />
          <span className="sr-only sm:not-sr-only">Source email</span>
        </Link>
      </div>
    </li>
  );
}

/** "Tomorrow  Monday, Dec 28": relative words get the full date beside them. */
function DayHeading({ id, day, now }: { id: string; day: Date; now: Date }) {
  const label = formatDayLabel(day.toISOString(), now);
  const full = format(day, "EEEE, MMM d");
  return (
    <h2 id={id} className="mb-2 flex items-baseline gap-2 text-sm font-semibold">
      {label}
      {label !== full && <span className="text-xs font-normal text-muted-foreground">{full}</span>}
    </h2>
  );
}

/** Day-by-day list; the layout used on phones and for scanning what's ahead. */
export function AgendaView({
  days,
  meetings,
  now,
  onSelect,
  className,
}: {
  days: Date[];
  meetings: Meeting[];
  now: Date;
  onSelect(m: Meeting): void;
  className?: string;
}) {
  const groups = days
    .map((day) => ({ day, items: meetings.filter((m) => isSameDay(new Date(m.start), day)) }))
    .filter((g) => g.items.length > 0);

  if (groups.length === 0) {
    return (
      <div className={cn("rounded-xl border", className)}>
        <EmptyState
          icon={CalendarOff}
          title="Nothing scheduled"
          description="No meetings, events or deadlines were found in your email for these days."
        />
      </div>
    );
  }

  return (
    <div className={cn("space-y-5", className)}>
      {groups.map(({ day, items }) => (
        <section key={day.toISOString()} aria-labelledby={`agenda-${day.getTime()}`}>
          <DayHeading id={`agenda-${day.getTime()}`} day={day} now={now} />
          <ul className="divide-y overflow-hidden rounded-xl border">
            {items.map((m) => (
              <AgendaRow key={m.id} meeting={m} onSelect={onSelect} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
