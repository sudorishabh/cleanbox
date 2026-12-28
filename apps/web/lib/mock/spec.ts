import type { RelativeTime } from "@/lib/dates";
import type {
  ActionStatus,
  CalendarItemKind,
  EmailType,
  MeetingChange,
  PriorityLevel,
  Rsvp,
} from "@/lib/types";
import type { PersonKey } from "./people";

/**
 * Compact authoring format for mock threads. Times are relative to "now"
 * and resolved by build.ts when a service asks for data.
 */
export interface MessageSpec {
  from: PersonKey;
  to?: PersonKey[];
  cc?: PersonKey[];
  at: RelativeTime;
  body: string;
  /** [filename, sizeKb] */
  attachments?: Array<readonly [string, number]>;
}

export interface MeetingSpec {
  kind?: CalendarItemKind;
  change?: MeetingChange;
  title: string;
  start: RelativeTime;
  durationMin?: number;
  allDay?: boolean;
  location?: string;
  joinUrl?: string;
  attendees: PersonKey[];
  rsvp?: Rsvp;
  addedToCalendar?: boolean;
  previousStart?: RelativeTime;
}

export interface ThreadSpec {
  id: string;
  account: "work" | "consulting";
  subject: string;
  status: ActionStatus;
  type: EmailType | null;
  priority?: readonly [PriorityLevel, number, string[]];
  unread?: boolean;
  starred?: boolean;
  labels?: string[];
  messages: MessageSpec[];
  summary?: string;
  actionItems?: string[];
  replies?: readonly [string, string, string];
  /** 0–1; below 0.7 the UI invites a correction. */
  confidence?: number;
  unsubscribe?: boolean;
  snoozedUntil?: RelativeTime;
  reminderNote?: string;
  meeting?: MeetingSpec;
  followUp?: { waitingOn: PersonKey; dueAt: RelativeTime; nudge: string };
}
