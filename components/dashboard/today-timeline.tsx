"use client";

import { Fragment } from "react";
import Link from "next/link";
import { format, isSameDay } from "date-fns";
import { CalendarOff } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/common/states";
import { COLOR_CLASSES, TYPE_DEFAULTS } from "@/lib/categories";
import { formatDayLabel } from "@/lib/dates";
import type { Meeting } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useNow } from "@/hooks/use-now";
import { Section } from "./section";

const KIND_COLOR = {
  meeting: COLOR_CLASSES[TYPE_DEFAULTS.meeting.color],
  event: COLOR_CLASSES[TYPE_DEFAULTS.event.color],
  deadline: COLOR_CLASSES.orange,
};

function TimelineItem({ meeting, past }: { meeting: Meeting; past: boolean }) {
  const colors = KIND_COLOR[meeting.kind];
  return (
    <li className={cn("relative flex gap-3 pb-4 last:pb-0", past && "opacity-55")}>
      <time dateTime={meeting.start} className="w-16 shrink-0 pt-0.5 text-right text-xs text-muted-foreground tabular-nums">
        {meeting.allDay ? "All day" : format(new Date(meeting.start), "h:mm a")}
      </time>
      <span aria-hidden className={cn("relative z-10 mt-1.5 size-2.5 shrink-0 rounded-full ring-4 ring-background", colors.dot)} />
      <Link href={`/inbox/${meeting.threadId}`} className="-mt-0.5 min-w-0 flex-1 rounded-md hover:underline">
        <span className="block truncate text-sm font-medium">{meeting.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {meeting.allDay
            ? meeting.kind === "deadline"
              ? "Deadline"
              : "All day"
            : `${format(new Date(meeting.start), "h:mm")}–${format(new Date(meeting.end), "h:mm a")}`}
          {meeting.location ? ` · ${meeting.location}` : meeting.joinUrl ? " · Online" : ""}
        </span>
      </Link>
    </li>
  );
}

/** Today's meetings with a "now" marker, then the rest of the week's events. */
export function TodayTimeline({ meetings, loading }: { meetings: Meeting[]; loading: boolean }) {
  const now = useNow();

  if (loading || !now) {
    return (
      <Section title="Today">
        <div className="space-y-3 rounded-xl border p-4" role="status" aria-label="Loading schedule">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      </Section>
    );
  }

  const active = meetings.filter((m) => m.change !== "cancellation");
  const today = active.filter((m) => isSameDay(new Date(m.start), now));
  const upcoming = active.filter((m) => new Date(m.start) > now && !isSameDay(new Date(m.start), now)).slice(0, 5);
  const firstFuture = today.findIndex((m) => new Date(m.end) > now);

  return (
    <Section title="Today" href="/calendar" linkLabel="Open calendar">
      <div className="rounded-xl border p-4">
        {today.length === 0 ? (
          <EmptyState className="py-6" icon={CalendarOff} title="No meetings today" description="A clear day for deep work." />
        ) : (
          <ol className="relative" aria-label="Today's schedule">
            <span aria-hidden className="absolute top-2 bottom-2 left-[5.05rem] w-px bg-border" />
            {today.map((m, i) => (
              <Fragment key={m.id}>
                {i === firstFuture && (
                  <li className="relative mb-4 flex items-center gap-3" aria-label={`Now, ${format(now, "h:mm a")}`}>
                    <span className="w-16 text-right text-xs font-semibold text-rose-600 dark:text-rose-400">Now</span>
                    <span aria-hidden className="relative z-10 h-px flex-1 bg-rose-500" />
                  </li>
                )}
                <TimelineItem meeting={m} past={new Date(m.end) <= now} />
              </Fragment>
            ))}
          </ol>
        )}

        {upcoming.length > 0 && (
          <div className="mt-4 border-t pt-3">
            <h3 className="mb-2 text-xs font-medium text-muted-foreground">Coming up this week</h3>
            <ul className="space-y-2">
              {upcoming.map((m) => (
                <li key={m.id}>
                  <Link href={`/inbox/${m.threadId}`} className="flex items-center gap-2 rounded-md text-sm hover:underline">
                    <span aria-hidden className={cn("size-2 shrink-0 rounded-full", KIND_COLOR[m.kind].dot)} />
                    <span className="min-w-0 flex-1 truncate">{m.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatDayLabel(m.start, now)}
                      {!m.allDay && `, ${format(new Date(m.start), "h:mm a")}`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}
