import {
  detectStatus,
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
  source: "signal" | "user";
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

/** Sorts a thread by rules of thumb only. Messages are oldest first. */
export function classifyThread(input: {
  messages: ProviderMessageMeta[];
  mailboxEmail: string;
  followUpDays: number;
  now: Date;
  user: UserState;
}): Classification {
  const { messages, mailboxEmail, user } = input;
  const last = messages[messages.length - 1]!;
  const lastFromOthers = [...messages].reverse().find((m) => !isFromMe(m, mailboxEmail));

  const signal = typeFromSignals(lastFromOthers ?? last);
  const type = user.lockedType ? user.lockedType.type : (signal?.type ?? null);
  const expect = expectation(last, type, mailboxEmail);

  const status = detectStatus({
    inInbox: messages.some((m) => m.inInbox),
    doneAt: user.doneAt,
    providerSpam: messages.some((m) => m.isSpam),
    snoozedUntil: user.snoozedUntil,
    now: input.now,
    lastMessageFromMe: isFromMe(last, mailboxEmail),
    lastMessageAt: last.sentAt,
    responseExpectation: expect.value,
    followUpDays: input.followUpDays,
    userStatusOverride: user.statusOverride,
  });

  const unread = messages.some((m) => !m.isRead);
  const p = priority(status, type, last, unread);
  const level = user.lockedPriority?.level ?? p.level;

  return {
    status,
    type,
    responseExpectation: expect.value,
    priorityLevel: level,
    priorityScore: user.lockedPriority ? { high: 80, medium: 50, low: 20 }[level] : p.score,
    priorityReasons: user.lockedPriority ? ["You set this priority"] : p.reasons,
    confidence: user.lockedType ? 1 : (signal?.confidence ?? 0.7),
    reason: user.lockedType
      ? "You chose this category."
      : (signal?.reason ?? (expect.reason || "Nothing in it asks for action.")),
    source: user.lockedType ? "user" : "signal",
  };
}
