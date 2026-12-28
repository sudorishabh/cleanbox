import { addDays, addHours, format, nextMonday, nextSaturday, set } from "date-fns";

export interface SnoozePreset {
  id: string;
  label: string;
  /** Computed when the user picks it, never during render. */
  resolve: (now: Date) => Date;
}

const at9 = (d: Date) => set(d, { hours: 9, minutes: 0, seconds: 0, milliseconds: 0 });

export const SNOOZE_PRESETS: SnoozePreset[] = [
  { id: "later", label: "Later today", resolve: (now) => addHours(now, 3) },
  { id: "tomorrow", label: "Tomorrow morning", resolve: (now) => at9(addDays(now, 1)) },
  { id: "weekend", label: "This weekend", resolve: (now) => at9(nextSaturday(now)) },
  { id: "next-week", label: "Next week", resolve: (now) => at9(nextMonday(now)) },
];

export function describeSnooze(date: Date) {
  return format(date, "EEE, MMM d 'at' h:mm a");
}
