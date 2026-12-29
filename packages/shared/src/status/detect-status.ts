import type { ActionStatus } from "../domain";

export type ResponseExpectation = "from_me" | "from_others" | "none";

export interface StatusInput {
  /** false when archived at the provider. */
  inInbox: boolean;
  /** When the user marked the thread done in the app. */
  doneAt: Date | null;
  providerSpam: boolean;
  snoozedUntil: Date | null;
  now: Date;
  lastMessageFromMe: boolean;
  lastMessageAt: Date;
  /** Who, if anyone, is expected to answer next (classifier or heuristic). */
  responseExpectation: ResponseExpectation;
  /** Days of silence after my message before it becomes "follow up due". */
  followUpDays: number;
  /**
   * When an open follow-up the user asked for ("remind me if no reply") falls due. It takes
   * the place of followUpDays and applies whatever the classifier expected.
   */
  followUpDueAt?: Date | null;
  /** A status the user set by hand, and when. */
  userStatusOverride?: { status: ActionStatus; setAt: Date } | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The thread's action status (design §6). Pure and deterministic: the first rule that
 * matches wins. A message newer than `doneAt` or the manual override cancels them, so a
 * reply to a finished thread brings it back.
 */
export function detectStatus(input: StatusInput): ActionStatus {
  const last = input.lastMessageAt.getTime();
  const doneSinceLastMessage = input.doneAt !== null && input.doneAt.getTime() >= last;

  if (doneSinceLastMessage || !input.inInbox || input.providerSpam) return "done";
  if (input.snoozedUntil && input.snoozedUntil.getTime() > input.now.getTime()) return "reminder";

  const asked = input.followUpDueAt?.getTime();
  const override = input.userStatusOverride;
  if (override && override.setAt.getTime() >= last) {
    // "Waiting" by hand with a reminder set still falls due when the reminder does.
    if (override.status === "waiting" && asked !== undefined && input.now.getTime() > asked) return "follow_up_due";
    return override.status;
  }

  if (!input.lastMessageFromMe && input.responseExpectation === "from_me") return "needs_reply";
  // A reminder the user asked for counts even when nobody seemed expected to answer.
  if (input.lastMessageFromMe && (input.responseExpectation === "from_others" || asked !== undefined)) {
    const due = asked ?? last + input.followUpDays * DAY_MS;
    return input.now.getTime() > due ? "follow_up_due" : "waiting";
  }
  return "fyi";
}

/**
 * When the status will next change by itself with nothing else happening: the end of a
 * snooze, or the moment a wait becomes "follow up due". Null when only a new message or a
 * user action can change it. The timer sweep re-checks the thread at this time.
 */
export function nextStatusChangeAt(input: StatusInput): Date | null {
  const now = input.now.getTime();
  const last = input.lastMessageAt.getTime();
  const doneSinceLastMessage = input.doneAt !== null && input.doneAt.getTime() >= last;
  if (doneSinceLastMessage || !input.inInbox || input.providerSpam) return null;
  if (input.snoozedUntil && input.snoozedUntil.getTime() > now) return input.snoozedUntil;

  const asked = input.followUpDueAt?.getTime();
  const override = input.userStatusOverride;
  if (override && override.setAt.getTime() >= last) {
    return override.status === "waiting" && asked !== undefined && asked >= now ? new Date(asked + 1) : null;
  }

  if (input.lastMessageFromMe && (input.responseExpectation === "from_others" || asked !== undefined)) {
    const due = asked ?? last + input.followUpDays * DAY_MS;
    // detectStatus calls it due once now is past `due`.
    return due >= now ? new Date(due + 1) : null;
  }
  return null;
}
