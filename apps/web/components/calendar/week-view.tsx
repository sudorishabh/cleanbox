"use client";

import { differenceInMinutes, format, isSameDay, startOfDay } from "date-fns";
import { AccountDot } from "@/components/common/account-dot";
import { KIND_META, RSVP_LABEL, hourRange, isCanceled, layoutDay } from "@/lib/calendar";
import type { Meeting } from "@/lib/types";
import { cn } from "@/lib/utils";

const HOUR_PX = 52;
/** Short items still need room for a readable title. */
const MIN_BLOCK_PX = 24;

function timeRange(m: Meeting) {
  return `${format(new Date(m.start), "h:mm")}–${format(new Date(m.end), "h:mm a")}`;
}

/** Spoken summary for an item, since its position on the grid carries the time. */
export function describeMeeting(m: Meeting) {
  const when = m.allDay ? `${format(new Date(m.start), "EEEE, MMM d")}, all day` : `${format(new Date(m.start), "EEEE, MMM d")}, ${timeRange(m)}`;
  const status = isCanceled(m) ? "Canceled" : m.kind === "meeting" ? RSVP_LABEL[m.rsvp] : KIND_META[m.kind].label.slice(0, -1);
  return `${m.title}. ${when}. ${status}.`;
}

function AllDayChip({ meeting, onSelect }: { meeting: Meeting; onSelect(m: Meeting): void }) {
  const { colors, icon: Icon } = KIND_META[meeting.kind];
  return (
    <button
      type="button"
      onClick={() => onSelect(meeting)}
      aria-label={describeMeeting(meeting)}
      className={cn(
        "flex w-full items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-left text-xs font-medium",
        colors.soft,
        colors.border,
      )}
    >
      <Icon aria-hidden className={cn("size-3 shrink-0", colors.text)} />
      <span className="truncate">{meeting.title}</span>
    </button>
  );
}

function Block({
  meeting,
  top,
  height,
  lane,
  lanes,
  onSelect,
}: {
  meeting: Meeting;
  top: number;
  height: number;
  lane: number;
  lanes: number;
  onSelect(m: Meeting): void;
}) {
  const { colors } = KIND_META[meeting.kind];
  const canceled = isCanceled(meeting);
  // Each line is 15px plus 4px of padding: only show the lines that fit.
  const lines = Math.floor((height - 4) / 15);
  return (
    <button
      type="button"
      onClick={() => onSelect(meeting)}
      aria-label={describeMeeting(meeting)}
      style={{ top, height, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }}
      className={cn(
        "absolute flex flex-col items-stretch justify-start overflow-hidden rounded-md border py-0.5 pr-1.5 pl-2.5 text-left text-xs leading-tight transition-shadow hover:z-20 hover:shadow-md",
        colors.soft,
        colors.border,
        canceled && "border-dashed bg-transparent opacity-70 dark:bg-transparent",
      )}
    >
      <span aria-hidden className={cn("absolute inset-y-1 left-1 w-[3px] rounded-full", colors.dot, canceled && "opacity-40")} />
      <span className={cn("truncate font-medium", canceled && "line-through")}>{meeting.title}</span>
      {lines >= 2 && (
        <span className="flex items-center gap-1 text-muted-foreground">
          <AccountDot accountId={meeting.accountId} className="size-1.5" />
          <span className="truncate">{canceled ? "Canceled" : timeRange(meeting)}</span>
        </span>
      )}
      {lines >= 3 && !canceled && meeting.kind === "meeting" && meeting.rsvp === "needs_action" && (
        <span className="block truncate font-medium text-rose-700 dark:text-rose-300">Reply needed</span>
      )}
    </button>
  );
}

/** Seven day columns on a shared hour axis, with all-day items in their own row. */
export function WeekView({
  days,
  meetings,
  now,
  onSelect,
}: {
  days: Date[];
  meetings: Meeting[];
  now: Date;
  onSelect(m: Meeting): void;
}) {
  const [firstHour, lastHour] = hourRange(meetings);
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const forDay = (day: Date) => meetings.filter((m) => isSameDay(new Date(m.start), day));
  const hasAllDay = meetings.some((m) => m.allDay);
  const cols = "grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))]";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
      <div className={cn(cols, "border-b bg-muted/30")}>
        <div />
        {days.map((day) => {
          const today = isSameDay(day, now);
          return (
            <div key={day.toISOString()} className="border-l px-2 py-2 text-center">
              <div className="text-xs text-muted-foreground">{format(day, "EEE")}</div>
              <div
                className={cn(
                  "mx-auto mt-0.5 flex size-7 items-center justify-center rounded-full text-sm font-semibold tabular-nums",
                  today && "bg-primary text-primary-foreground",
                )}
                aria-current={today ? "date" : undefined}
              >
                {format(day, "d")}
              </div>
            </div>
          );
        })}
        {hasAllDay && (
          <>
            <div className="border-t py-1.5 pr-2 text-right text-[11px] text-muted-foreground">All day</div>
            {days.map((day) => (
              <div key={day.toISOString()} className="space-y-1 border-t border-l p-1">
                {forDay(day)
                  .filter((m) => m.allDay)
                  .map((m) => (
                    <AllDayChip key={m.id} meeting={m} onSelect={onSelect} />
                  ))}
              </div>
            ))}
          </>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={cn(cols, "relative")} style={{ height: hours.length * HOUR_PX }}>
          <div className="relative">
            {hours.map((h, i) => (
              <span
                key={h}
                className="absolute right-2 -translate-y-1/2 text-[11px] text-muted-foreground tabular-nums"
                style={{ top: i * HOUR_PX }}
              >
                {i === 0 ? "" : format(new Date(2000, 0, 1, h), "h a")}
              </span>
            ))}
          </div>
          {days.map((day) => {
            const dayStart = startOfDay(day);
            const offset = (iso: string) => (differenceInMinutes(new Date(iso), dayStart) / 60 - firstHour) * HOUR_PX;
            const today = isSameDay(day, now);
            return (
              <div
                key={day.toISOString()}
                className={cn("relative border-l", today && "bg-primary/[0.025]")}
                aria-label={format(day, "EEEE, MMMM d")}
                role="group"
              >
                {hours.map((h, i) => (
                  <div key={h} aria-hidden className="absolute inset-x-0 border-t border-border/70" style={{ top: i * HOUR_PX }} />
                ))}
                {layoutDay(forDay(day).filter((m) => !m.allDay)).map(({ meeting, lane, lanes }) => {
                  const top = offset(meeting.start);
                  return (
                    <Block
                      key={meeting.id}
                      meeting={meeting}
                      top={top}
                      height={Math.max(offset(meeting.end) - top - 2, MIN_BLOCK_PX)}
                      lane={lane}
                      lanes={lanes}
                      onSelect={onSelect}
                    />
                  );
                })}
                {today && offset(now.toISOString()) > 0 && offset(now.toISOString()) < hours.length * HOUR_PX && (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
                    style={{ top: offset(now.toISOString()) }}
                  >
                    <span className="-ml-1 size-2 rounded-full bg-rose-500" />
                    <span className="h-px flex-1 bg-rose-500" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
