import {
  addDays,
  differenceInCalendarDays,
  format,
  formatDistanceToNowStrict,
  isSameDay,
  isSameYear,
  set,
  startOfDay,
} from "date-fns";

/** A point in time relative to "now": [dayOffset, "HH:mm"]. 0 = today, -1 = yesterday. */
export type RelativeTime = readonly [dayOffset: number, time: string];

/** Resolves a relative time against `now` into an ISO string. */
export function resolve(now: Date, [dayOffset, time]: RelativeTime): string {
  const [hours, minutes] = time.split(":").map(Number);
  return set(addDays(startOfDay(now), dayOffset), { hours, minutes, seconds: 0, milliseconds: 0 }).toISOString();
}

/** Compact timestamp for list rows: "9:41 AM", "Yesterday", "Mon", "Mar 4". */
export function formatListTime(iso: string, now: Date): string {
  const date = new Date(iso);
  if (isSameDay(date, now)) return format(date, "h:mm a");
  const diff = differenceInCalendarDays(now, date);
  if (diff === 1) return "Yesterday";
  if (diff > 1 && diff < 7) return format(date, "EEE");
  if (diff < 0) return format(date, "EEE, MMM d");
  return isSameYear(date, now) ? format(date, "MMM d") : format(date, "MMM d, yyyy");
}

/** Full timestamp for message headers: "Mon, Mar 4, 9:41 AM". */
export function formatFullTime(iso: string): string {
  return format(new Date(iso), "EEE, MMM d, h:mm a");
}

export function formatTimeOfDay(iso: string): string {
  return format(new Date(iso), "h:mm a");
}

/** "in 3 days" / "2 hours ago". */
export function formatRelative(iso: string): string {
  return formatDistanceToNowStrict(new Date(iso), { addSuffix: true });
}

export function formatDayLabel(iso: string, now: Date): string {
  const date = new Date(iso);
  const diff = differenceInCalendarDays(date, now);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return format(date, "EEEE, MMM d");
}
