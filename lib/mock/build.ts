import { addDays, addMinutes, startOfDay, subMinutes } from "date-fns";
import { resolve } from "@/lib/dates";
import type {
  Account,
  Attachment,
  Category,
  DailyStat,
  EmailMessage,
  EmailType,
  FollowUp,
  Meeting,
  Person,
  Priority,
  Thread,
  ThreadInsights,
} from "@/lib/types";
import { PEOPLE, type PersonKey } from "./people";
import type { ThreadSpec } from "./spec";
import { CONSULTING_THREADS } from "./threads/consulting";
import { WORK_THREADS } from "./threads/work";

export const ACCOUNT_IDS = { work: "acc-work", consulting: "acc-consulting" } as const;

export interface Seed {
  accounts: Account[];
  labels: Category[];
  threads: Thread[];
  meetings: Meeting[];
  followUps: FollowUp[];
  stats: DailyStat[];
}

const ME_KEYS: PersonKey[] = ["meWork", "meConsulting"];

function buildAccounts(now: Date): Account[] {
  return [
    {
      id: ACCOUNT_IDS.work,
      provider: "outlook",
      email: PEOPLE.meWork.email,
      displayName: "Work",
      color: "blue",
      syncState: "synced",
      lastSyncedAt: subMinutes(now, 2).toISOString(),
      connectedAt: addDays(now, -120).toISOString(),
    },
    {
      id: ACCOUNT_IDS.consulting,
      provider: "gmail",
      email: PEOPLE.meConsulting.email,
      displayName: "Consulting",
      color: "coral",
      syncState: "synced",
      lastSyncedAt: subMinutes(now, 4).toISOString(),
      connectedAt: addDays(now, -300).toISOString(),
    },
  ];
}

/** Custom labels; static, so they do not depend on the current date. */
export function buildLabels(): Category[] {
  const labels: Array<[string, string, Category["color"], string]> = [
    ["lbl-atlas", "Project Atlas", "indigo", "flag"],
    ["lbl-hiring", "Hiring", "teal", "briefcase"],
    ["lbl-travel", "Travel", "sky", "plane"],
    ["lbl-finance", "Finance", "lime", "bookmark"],
    ["lbl-clients", "Clients", "amber", "star"],
  ];
  return labels.map(([id, name, color, icon], order) => ({
    id: `label:${id}`,
    kind: "label",
    key: id,
    name,
    color,
    icon,
    system: false,
    order,
  }));
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  fig: "application/octet-stream",
};

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const match = clean.match(/^.*?[.!?](\s|$)/);
  return (match ? match[0] : clean).trim();
}

const DEFAULT_REPLIES: Record<EmailType | "none", [string, string, string]> = {
  meeting: ["Works for me, see you then.", "Could we find another time?", "Thanks, I'll be there."],
  event: ["Thanks, count me in.", "Is there a recording?", "Not this time, thanks."],
  task: ["On it.", "Thanks, I'll get back to you shortly.", "Could you share a bit more detail?"],
  newsletter: ["Thanks!", "Great issue.", "Please remove me from this list."],
  receipt: ["Thanks.", "Could you send a PDF invoice?", "Please update the billing address."],
  promotion: ["Thanks, not interested.", "Please unsubscribe me.", "Thanks!"],
  spam: ["Not interested.", "Please remove me.", "Unsubscribe."],
  none: ["Thanks!", "Sounds good.", "Let me get back to you."],
};

function defaultPriority(spec: ThreadSpec): Priority {
  if (spec.type === "spam") return { level: "low", score: 2, reasons: ["Looks like spam"] };
  if (spec.type === "newsletter" || spec.type === "promotion")
    return { level: "low", score: 15, reasons: ["Sent to a mailing list"] };
  return { level: "medium", score: 45, reasons: ["Direct message"] };
}

function buildInsights(spec: ThreadSpec, messages: EmailMessage[]): ThreadInsights {
  const last = messages[messages.length - 1];
  const summary =
    spec.summary ??
    (spec.type === "newsletter"
      ? `${last.from.name}: ${firstSentence(last.bodyText)}`
      : firstSentence(last.bodyText));
  return {
    summary,
    actionItems: (spec.actionItems ?? []).map((text, i) => ({ id: `${spec.id}-ai-${i}`, text, done: false })),
    smartReplies: spec.replies ? [...spec.replies] as [string, string, string] : DEFAULT_REPLIES[spec.type ?? "none"],
    categoryConfidence: spec.confidence ?? 0.92,
    unsubscribeSuggested: spec.unsubscribe,
  };
}

function person(key: PersonKey): Person {
  return { ...PEOPLE[key] };
}

function buildThread(spec: ThreadSpec, now: Date): Thread {
  const accountId = ACCOUNT_IDS[spec.account];
  const messages: EmailMessage[] = spec.messages.map((m, i) => ({
    id: `${spec.id}-m${i}`,
    threadId: spec.id,
    from: person(m.from),
    to: (m.to ?? []).map(person),
    cc: m.cc?.map(person),
    sentAt: resolve(now, m.at),
    bodyText: m.body,
    isFromMe: ME_KEYS.includes(m.from),
    attachments: (m.attachments ?? []).map(([filename, kb], j): Attachment => ({
      id: `${spec.id}-m${i}-a${j}`,
      filename,
      mimeType: MIME_BY_EXT[filename.split(".").pop() ?? ""] ?? "application/octet-stream",
      sizeBytes: kb * 1024,
    })),
  }));

  const participants = new Map<string, Person>();
  for (const m of spec.messages) {
    for (const key of [m.from, ...(m.to ?? []), ...(m.cc ?? [])]) {
      if (!ME_KEYS.includes(key)) participants.set(key, person(key));
    }
  }

  const last = messages[messages.length - 1];
  const priority: Priority = spec.priority
    ? { level: spec.priority[0], score: spec.priority[1], reasons: spec.priority[2] }
    : defaultPriority(spec);

  return {
    id: spec.id,
    accountId,
    subject: spec.subject,
    snippet: last.bodyText.replace(/\s+/g, " ").slice(0, 160),
    participants: [...participants.values()],
    messages,
    lastMessageAt: last.sentAt,
    unread: spec.unread ?? false,
    starred: spec.starred ?? false,
    hasAttachments: messages.some((m) => m.attachments.length > 0),
    status: spec.status,
    type: spec.type,
    labelIds: spec.labels ?? [],
    priority,
    snoozedUntil: spec.snoozedUntil ? resolve(now, spec.snoozedUntil) : undefined,
    reminderNote: spec.reminderNote,
    followUpId: spec.followUp ? `fu-${spec.id}` : undefined,
    meetingId: spec.meeting ? `mt-${spec.id}` : undefined,
    insights: buildInsights(spec, messages),
  };
}

function buildMeeting(spec: ThreadSpec, now: Date): Meeting | null {
  const m = spec.meeting;
  if (!m) return null;
  const start = resolve(now, m.start);
  const end = addMinutes(new Date(start), m.durationMin ?? 30).toISOString();
  const organizerKey = spec.messages[0].from;
  return {
    id: `mt-${spec.id}`,
    threadId: spec.id,
    accountId: ACCOUNT_IDS[spec.account],
    kind: m.kind ?? "meeting",
    change: m.change ?? "invite",
    title: m.title,
    start,
    end,
    allDay: m.allDay ?? false,
    location: m.location,
    joinUrl: m.joinUrl,
    organizer: person(organizerKey),
    attendees: m.attendees.map(person),
    rsvp: m.rsvp ?? "needs_action",
    addedToCalendar: m.addedToCalendar ?? false,
    previousStart: m.previousStart ? resolve(now, m.previousStart) : undefined,
  };
}

function buildFollowUp(spec: ThreadSpec, now: Date): FollowUp | null {
  const f = spec.followUp;
  if (!f) return null;
  const dueAt = resolve(now, f.dueAt);
  const state = spec.status === "done" ? "resolved" : new Date(dueAt) <= now ? "due" : "pending";
  const firstSentByMe = spec.messages.find((m) => ME_KEYS.includes(m.from));
  return {
    id: `fu-${spec.id}`,
    threadId: spec.id,
    accountId: ACCOUNT_IDS[spec.account],
    state,
    createdAt: resolve(now, (firstSentByMe ?? spec.messages[0]).at),
    dueAt,
    waitingOn: person(f.waitingOn),
    suggestedNudge: f.nudge,
  };
}

/** Last 7 days of activity, oldest first. Today is a partial day. */
function buildStats(now: Date): DailyStat[] {
  const received = [46, 52, 39, 58, 21, 17, 34];
  const sent = [18, 22, 15, 24, 6, 4, 11];
  const responseMinutes = [94, 71, 128, 66, 210, 240, 58];
  const today = startOfDay(now);
  return received.map((r, i) => ({
    date: addDays(today, i - 6).toISOString(),
    received: r,
    sent: sent[i],
    avgResponseMinutes: responseMinutes[i],
  }));
}

/**
 * Builds the full mock dataset relative to `now`. Called lazily from the
 * service layer so dates are never read during render.
 */
export function buildSeed(now: Date): Seed {
  const specs = [...WORK_THREADS, ...CONSULTING_THREADS];
  return {
    accounts: buildAccounts(now),
    labels: buildLabels(),
    threads: specs.map((s) => buildThread(s, now)),
    meetings: specs.map((s) => buildMeeting(s, now)).filter((m): m is Meeting => m !== null),
    followUps: specs.map((s) => buildFollowUp(s, now)).filter((f): f is FollowUp => f !== null),
    stats: buildStats(now),
  };
}
