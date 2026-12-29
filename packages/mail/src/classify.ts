import {
  detectStatus,
  nextStatusChangeAt,
  type ActionStatus,
  type EmailType,
  type PriorityLevel,
  type ResponseExpectation,
} from "@clearbox/shared";
import type { ProviderMessageMeta } from "@clearbox/providers";

/** What the user has set on a thread, which sorting must keep. */
export interface UserState {
  doneAt: Date | null;
  snoozedUntil: Date | null;
  statusOverride: { status: ActionStatus; setAt: Date } | null;
  lockedType: { type: EmailType | null } | null;
  lockedPriority: { level: PriorityLevel } | null;
}

/**
 * What an AI pass decided for the thread's current last message (design §5 step 3), kept
 * on later syncs until a new message arrives. A failed or capped pass keeps the signal
 * values with `unsure` set.
 */
export interface AiVerdict {
  type: EmailType | null;
  responseExpectation: ResponseExpectation;
  priority: { level: PriorityLevel; score: number; reasons: string[] };
  confidence: number;
  reason: string;
  unsure: boolean;
}

export interface Classification {
  status: ActionStatus;
  type: EmailType | null;
  responseExpectation: ResponseExpectation;
  priorityLevel: PriorityLevel;
  priorityScore: number;
  priorityReasons: string[];
  confidence: number;
  /** One sentence for "Why this category?". */
  reason: string;
  source: "signal" | "user" | "ai";
  unsure: boolean;
  /** Signals proved the type (spam, a list, an invitation, a receipt), so no AI call is needed. */
  signalDecided: boolean;
  /** When the status changes by itself (a snooze ends, a follow-up falls due), or null. */
  nextCheckAt: Date | null;
}

const RECEIPT_SUBJECT =
  /\b(receipt|invoice|order (?:confirmation|confirmed|#?\d+)|your order|payment (?:received|confirmation|confirmed)|booking confirmation|tax invoice)\b/i;
const NO_REPLY_SENDER = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|bounces?|alerts?|updates?)([+.\-_].*)?@/i;

export const isFromMe = (m: ProviderMessageMeta, mailboxEmail: string) =>
  m.sentByUser || m.from.email.toLowerCase() === mailboxEmail.toLowerCase();

/** The type a message's own signals prove, with the reason; null when signals are silent. */
function typeFromSignals(m: ProviderMessageMeta): { type: EmailType; reason: string; confidence: number } | null {
  if (m.isSpam) return { type: "spam", reason: "Gmail marked it as spam.", confidence: 0.95 };
  if (m.hasCalendarPart) return { type: "meeting", reason: "It contains a calendar invitation.", confidence: 0.9 };
  if (RECEIPT_SUBJECT.test(m.subject)) return { type: "receipt", reason: "The subject looks like a receipt or invoice.", confidence: 0.8 };
  if (m.providerCategoryHint === "promotions") {
    return { type: "promotion", reason: "Gmail filed it under Promotions.", confidence: 0.85 };
  }
  if (m.listUnsubscribe || m.listId) {
    return { type: "newsletter", reason: "It comes from a mailing list with an unsubscribe link.", confidence: 0.85 };
  }
  return null;
}

const NO_REPLY_TYPES = new Set<EmailType>(["newsletter", "receipt", "promotion", "spam", "meeting"]);

/**
 * Who should answer next, without AI (design §5 step 4 and the M2 notes): bulk and
 * automated mail expects nothing, my own last message expects others to answer, and a
 * person writing to me directly expects me to.
 */
function expectation(
  last: ProviderMessageMeta,
  type: EmailType | null,
  mailboxEmail: string,
): { value: ResponseExpectation; reason: string } {
  if (type && NO_REPLY_TYPES.has(type)) return { value: "none", reason: "" };
  if (isFromMe(last, mailboxEmail)) {
    return { value: "from_others", reason: "You sent the last message, so it's waiting on a reply." };
  }
  if (last.automated || NO_REPLY_SENDER.test(last.from.email)) {
    return { value: "none", reason: "It was sent automatically, so no reply is expected." };
  }
  if (last.providerCategoryHint && ["social", "updates", "forums"].includes(last.providerCategoryHint)) {
    return { value: "none", reason: "Gmail filed it as an update, so no reply is expected." };
  }
  const direct = last.to.some((a) => a.email.toLowerCase() === mailboxEmail.toLowerCase());
  if (direct) return { value: "from_me", reason: "A person wrote to you directly, so it likely needs your reply." };
  return { value: "none", reason: "You were copied, not addressed, so it's for your information." };
}

function priority(status: ActionStatus, type: EmailType | null, last: ProviderMessageMeta, unread: boolean) {
  const reasons: string[] = [];
  let score = 35;
  if (status === "needs_reply") {
    score = 60;
    reasons.push("Waiting on your reply");
  } else if (status === "follow_up_due") {
    score = 55;
    reasons.push("No reply yet to your message");
  } else if (type === "meeting") {
    score = 50;
    reasons.push("Calendar invitation");
  } else if (type && ["newsletter", "promotion", "spam"].includes(type)) {
    score = 15;
  } else if (type === "receipt") {
    score = 25;
  }
  if (unread && score >= 50) {
    score += 10;
    reasons.push("Unread");
  }
  if (last.attachments.length > 0 && score >= 50) reasons.push("Has attachments");
  // "High" is left to signals Clearbox doesn't have yet (VIPs, deadlines, AI), so it stays rare.
  const level: PriorityLevel = score >= 75 ? "high" : score >= 40 ? "medium" : "low";
  return { score: Math.min(100, score), level, reasons };
}

/**
 * Sorts a thread. Messages are oldest first. Without `ai` it uses rules of thumb only;
 * with it, the AI's type, expectation and priority stand in for them. Either way the
 * status comes from detectStatus, and what the user set wins.
 */
export function classifyThread(input: {
  messages: ProviderMessageMeta[];
  mailboxEmail: string;
  followUpDays: number;
  /** When the thread's open follow-up (one the user asked for) falls due. */
  followUpDueAt?: Date | null;
  now: Date;
  user: UserState;
  ai?: AiVerdict;
}): Classification {
  const { messages, mailboxEmail, user, ai } = input;
  const last = messages[messages.length - 1]!;
  const lastFromOthers = [...messages].reverse().find((m) => !isFromMe(m, mailboxEmail));

  const signal = typeFromSignals(lastFromOthers ?? last);
  const type = user.lockedType ? user.lockedType.type : ai ? ai.type : (signal?.type ?? null);
  const expect = ai ? { value: ai.responseExpectation, reason: "" } : expectation(last, type, mailboxEmail);

  const statusInput = {
    inInbox: messages.some((m) => m.inInbox),
    doneAt: user.doneAt,
    providerSpam: messages.some((m) => m.isSpam),
    snoozedUntil: user.snoozedUntil,
    now: input.now,
    lastMessageFromMe: isFromMe(last, mailboxEmail),
    lastMessageAt: last.sentAt,
    responseExpectation: expect.value,
    followUpDays: input.followUpDays,
    followUpDueAt: input.followUpDueAt ?? null,
    userStatusOverride: user.statusOverride,
  };
  const status = detectStatus(statusInput);

  const unread = messages.some((m) => !m.isRead);
  const p = ai?.priority ?? priority(status, type, last, unread);
  const level = user.lockedPriority?.level ?? p.level;

  return {
    status,
    type,
    responseExpectation: expect.value,
    priorityLevel: level,
    priorityScore: user.lockedPriority ? LEVEL_SCORE[level] : p.score,
    priorityReasons: user.lockedPriority ? ["You set this priority"] : p.reasons,
    confidence: user.lockedType ? 1 : ai ? ai.confidence : (signal?.confidence ?? 0.7),
    reason: user.lockedType
      ? "You chose this category."
      : ai
        ? ai.reason
        : (signal?.reason ?? (expect.reason || "Nothing in it asks for action.")),
    source: user.lockedType ? "user" : ai ? "ai" : "signal",
    unsure: !user.lockedType && (ai?.unsure ?? false),
    signalDecided: signal !== null,
    nextCheckAt: nextStatusChangeAt(statusInput),
  };
}

/** The score a priority level stands for, before adjustments. */
export const LEVEL_SCORE: Record<PriorityLevel, number> = { high: 80, medium: 50, low: 20 };

export const levelOf = (score: number): PriorityLevel => (score >= 75 ? "high" : score >= 40 ? "medium" : "low");

/**
 * The AI's priority, adjusted by what Clearbox knows (design §5 step 5): a VIP sender, a
 * deadline within two days, and how often the user writes to this sender.
 */
export function adjustPriority(
  ai: { level: PriorityLevel; reasons: string[] },
  facts: { vipSender: boolean; dueWithin48h: boolean; repliesToSender: number },
): { level: PriorityLevel; score: number; reasons: string[] } {
  let score = LEVEL_SCORE[ai.level];
  // Clearbox's own facts lead: they're certain, and the list keeps only three.
  const ours: string[] = [];
  const add = (points: number, reason: string) => {
    score += points;
    ours.push(reason);
  };
  if (facts.vipSender) add(15, "From a VIP");
  if (facts.dueWithin48h) add(15, "Due within 2 days");
  if (facts.repliesToSender >= 3) add(10, "You often write to this sender");
  score = Math.max(0, Math.min(100, score));
  return { level: levelOf(score), score, reasons: [...ours, ...ai.reasons].slice(0, 3) };
}
