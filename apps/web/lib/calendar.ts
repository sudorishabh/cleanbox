import { CalendarClock, Flag, Ticket, type LucideIcon } from "lucide-react";
import { COLOR_CLASSES, TYPE_DEFAULTS, type ColorClasses } from "@/lib/categories";
import type { CalendarItemKind, Meeting, Rsvp } from "@/lib/types";

/** One color and icon per calendar item kind, matching the inbox type chips. */
export const KIND_META: Record<CalendarItemKind, { label: string; colors: ColorClasses; icon: LucideIcon }> = {
  meeting: { label: "Meetings", colors: COLOR_CLASSES[TYPE_DEFAULTS.meeting.color], icon: CalendarClock },
  event: { label: "Events", colors: COLOR_CLASSES[TYPE_DEFAULTS.event.color], icon: Ticket },
  deadline: { label: "Deadlines", colors: COLOR_CLASSES.orange, icon: Flag },
};

export const RSVP_LABEL: Record<Rsvp, string> = {
  accepted: "Going",
  tentative: "Maybe",
  declined: "Not going",
  needs_action: "Reply needed",
};

export const isCanceled = (m: Meeting) => m.change === "cancellation";

/** Hours shown in the week grid: at least 8am–6pm, widened to fit every timed item. */
export function hourRange(meetings: Meeting[]): [number, number] {
  let first = 8;
  let last = 18;
  for (const m of meetings) {
    if (m.allDay) continue;
    const start = new Date(m.start);
    const end = new Date(m.end);
    first = Math.min(first, start.getHours());
    last = Math.max(last, end.getHours() + (end.getMinutes() > 0 ? 1 : 0));
  }
  return [first, Math.min(last, 24)];
}

export interface PlacedMeeting {
  meeting: Meeting;
  /** Zero-based column within its overlap group. */
  lane: number;
  /** Number of columns in its overlap group. */
  lanes: number;
}

/**
 * Lays out one day's timed items side by side where they overlap: each item
 * takes the first free lane, and every item in an overlapping cluster shares
 * that cluster's lane count so widths line up.
 */
export function layoutDay(meetings: Meeting[]): PlacedMeeting[] {
  const sorted = [...meetings].sort((a, b) => a.start.localeCompare(b.start) || b.end.localeCompare(a.end));
  const placed: PlacedMeeting[] = [];
  let cluster: PlacedMeeting[] = [];
  let laneEnds: string[] = [];
  let clusterEnd = "";

  const closeCluster = () => {
    for (const p of cluster) p.lanes = laneEnds.length;
    cluster = [];
    laneEnds = [];
  };

  for (const meeting of sorted) {
    if (cluster.length && meeting.start >= clusterEnd) closeCluster();
    let lane = laneEnds.findIndex((end) => end <= meeting.start);
    if (lane === -1) lane = laneEnds.push(meeting.end) - 1;
    else laneEnds[lane] = meeting.end;
    const item = { meeting, lane, lanes: 1 };
    cluster.push(item);
    placed.push(item);
    clusterEnd = cluster.length === 1 ? meeting.end : clusterEnd > meeting.end ? clusterEnd : meeting.end;
  }
  closeCluster();
  return placed;
}
