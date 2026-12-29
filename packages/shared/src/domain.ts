/**
 * Domain model for Clearbox, shared by the web app and the API. Browser-safe: types and constants only.
 * The list unit is the Thread: action status, type and priority live on the
 * conversation, because that is what the user acts on.
 */

// ---------- Shared ----------
export type ID = string;
export type ISODateString = string;

export interface Person {
  name: string;
  email: string;
  isVip?: boolean;
  /** Relationship used in priority reasons, e.g. "Your manager". */
  relationship?: string;
}

// ---------- Accounts ----------
export type Provider = "gmail" | "outlook";
export type SyncState = "synced" | "syncing" | "error" | "disconnected";
export const ACCOUNT_COLORS = ["blue", "coral", "violet", "teal", "amber", "pink"] as const;
export type AccountColor = (typeof ACCOUNT_COLORS)[number];

export interface Account {
  id: ID;
  provider: Provider;
  email: string;
  /** Short name shown in the UI, e.g. "Consulting" or "Work". */
  displayName: string;
  color: AccountColor;
  syncState: SyncState;
  lastSyncedAt: ISODateString | null;
  errorMessage?: string;
  connectedAt: ISODateString;
  /** While the first sync runs: how far it got, e.g. "Read 400 of about 1,200 conversations". */
  syncProgress?: { percent: number; label: string } | null;
}

// ---------- Categories ----------
export const ACTION_STATUSES = [
  "needs_reply",
  "waiting",
  "follow_up_due",
  "reminder",
  "fyi",
  "done",
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const EMAIL_TYPES = [
  "meeting",
  "event",
  "task",
  "newsletter",
  "receipt",
  "promotion",
  "spam",
] as const;
export type EmailType = (typeof EMAIL_TYPES)[number];

export type CategoryKind = "status" | "type" | "label";

export const CATEGORY_COLORS = [
  "rose",
  "amber",
  "orange",
  "violet",
  "sky",
  "emerald",
  "blue",
  "indigo",
  "teal",
  "cyan",
  "lime",
  "pink",
  "zinc",
] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

/** Visual and naming config for a status, a type or a custom label. */
export interface Category {
  /** "status:needs_reply", "type:meeting" or "label:<id>". */
  id: ID;
  kind: CategoryKind;
  key: string;
  name: string;
  color: CategoryColor;
  /** Key into the icon registry in lib/categories.ts. */
  icon: string;
  /** Statuses and types are system categories and cannot be deleted. */
  system: boolean;
  order: number;
}

// ---------- Priority & AI ----------
export const PRIORITY_LEVELS = ["high", "medium", "low"] as const;
export type PriorityLevel = (typeof PRIORITY_LEVELS)[number];

export interface Priority {
  level: PriorityLevel;
  /** 0–100. */
  score: number;
  reasons: string[];
}

export interface ActionItem {
  id: ID;
  text: string;
  done: boolean;
  dueAt?: ISODateString;
}

/** Everything the AI produced for a thread. Always rendered in an AI surface. */
export interface ThreadInsights {
  /** On demand, from Milestone 5. */
  summary?: string;
  actionItems: ActionItem[];
  /** On demand, from Milestone 5. */
  smartReplies?: [string, string, string];
  /** 0–1. Low values surface the one-click correction affordance. */
  categoryConfidence: number;
  /** The classifier wasn't sure (confidence under AI_UNSURE_THRESHOLD, or no usable answer). */
  unsure?: boolean;
  unsubscribeSuggested?: boolean;
}

// ---------- Messages & threads ----------
export interface Attachment {
  id: ID;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface EmailMessage {
  id: ID;
  threadId: ID;
  from: Person;
  to: Person[];
  cc?: Person[];
  sentAt: ISODateString;
  bodyText: string;
  attachments: Attachment[];
  isFromMe: boolean;
}

export interface Thread {
  id: ID;
  accountId: ID;
  subject: string;
  snippet: string;
  participants: Person[];
  /** Oldest first. */
  messages: EmailMessage[];
  lastMessageAt: ISODateString;
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;

  status: ActionStatus;
  /** null = a general conversation with no type chip. */
  type: EmailType | null;
  labelIds: ID[];
  priority: Priority;

  /** Set when status is "reminder". */
  snoozedUntil?: ISODateString;
  reminderNote?: string;
  followUpId?: ID;
  meetingId?: ID;
  insights?: ThreadInsights;
}

/** Fields a user action may change on one or more threads. */
export type ThreadPatch = Partial<
  Pick<Thread, "status" | "type" | "labelIds" | "unread" | "starred" | "snoozedUntil" | "reminderNote">
> & { priorityLevel?: PriorityLevel };

export interface CategoryCorrection {
  /** The category the AI chose and the user rejected. */
  from: { kind: "status"; value: ActionStatus } | { kind: "type"; value: EmailType | null };
  to: { kind: "status"; value: ActionStatus } | { kind: "type"; value: EmailType | null };
}

/** An email the user is sending (or scheduling). */
export interface OutgoingEmail {
  accountId: ID;
  threadId?: ID;
  to: string[];
  cc?: string[];
  subject: string;
  bodyText: string;
  /** Send later instead of now. */
  scheduledFor?: ISODateString;
  /** "Remind me if no reply in N days." */
  remindAfterDays?: number;
}

// ---------- Follow-ups ----------
export type FollowUpState = "pending" | "due" | "resolved";

/** A tracked expectation of a reply ("Remind me if no reply in 3 days"). */
export interface FollowUp {
  id: ID;
  threadId: ID;
  accountId: ID;
  state: FollowUpState;
  createdAt: ISODateString;
  dueAt: ISODateString;
  waitingOn: Person;
  /** AI-drafted nudge email body. */
  suggestedNudge?: string;
}

/** Kanban columns map onto action statuses. */
export const BOARD_COLUMNS = ["needs_reply", "waiting", "follow_up_due", "done"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

// ---------- Meetings & events ----------
export type CalendarItemKind = "meeting" | "event" | "deadline";
export type MeetingChange = "invite" | "reschedule" | "cancellation" | "update";
export type Rsvp = "accepted" | "tentative" | "declined" | "needs_action";

export interface Meeting {
  id: ID;
  /** Link back to the source email. */
  threadId: ID;
  accountId: ID;
  kind: CalendarItemKind;
  change: MeetingChange;
  title: string;
  start: ISODateString;
  end: ISODateString;
  allDay: boolean;
  location?: string;
  joinUrl?: string;
  organizer: Person;
  attendees: Person[];
  rsvp: Rsvp;
  addedToCalendar: boolean;
  /**
   * True when read from a calendar invitation, which can be answered; false when the AI
   * found it in the text. Sample data leaves it out and is treated as an invitation.
   */
  invitation?: boolean;
  /** For reschedules: the original start time. */
  previousStart?: ISODateString;
}

// ---------- Filters ----------
export interface DateRange {
  from?: ISODateString;
  to?: ISODateString;
}

export interface ThreadFilter {
  accountIds?: ID[];
  statuses?: ActionStatus[];
  types?: EmailType[];
  priorities?: PriorityLevel[];
  labelIds?: ID[];
  vipOnly?: boolean;
  unreadOnly?: boolean;
  hasAttachment?: boolean;
  dateRange?: DateRange;
  /** Sender name or address fragment, e.g. "amazon". */
  from?: string;
  /** Free text matched against subject, snippet and body. */
  query?: string;
}

/** Counts shown beside sidebar items and on dashboard stat cards. */
export interface Counts {
  total: number;
  unread: number;
  byStatus: Record<ActionStatus, number>;
  byType: Record<EmailType, number>;
  byLabel: Record<ID, number>;
  byAccount: Record<ID, number>;
  vip: number;
}

// ---------- Dashboard ----------
export interface DailyBriefing {
  generatedAt: ISODateString;
  greeting: string;
  paragraphs: string[];
}

export interface DailyStat {
  /** Day the stat covers (local midnight). */
  date: ISODateString;
  received: number;
  sent: number;
  avgResponseMinutes: number;
}

// ---------- Settings ----------
export interface Rule {
  id: ID;
  enabled: boolean;
  when: { field: "from" | "domain" | "subject"; op: "contains" | "equals"; value: string };
  then: {
    setType?: EmailType;
    setStatus?: ActionStatus;
    addLabelId?: ID;
    setPriority?: PriorityLevel;
  };
}

export const AI_FEATURES = [
  "autoCategorize",
  "priorityScoring",
  "summaries",
  "smartReplies",
  "followUpDetection",
  "meetingExtraction",
  "unsubscribeSuggestions",
  "dailyBriefing",
] as const;
export type AiFeature = (typeof AI_FEATURES)[number];
export type ReplyTone = "concise" | "friendly" | "formal";
export type ThemePreference = "light" | "dark" | "system";

export interface Settings {
  defaultFollowUpDays: number;
  ai: Record<AiFeature, boolean> & { replyTone: ReplyTone };
  notifications: {
    needsReply: boolean;
    followUpDue: boolean;
    meetingChanges: boolean;
    dailyDigest: boolean;
  };
  theme: ThemePreference;
}
