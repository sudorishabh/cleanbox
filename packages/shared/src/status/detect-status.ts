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
  /** A per-thread follow-up's due time, which takes the place of followUpDays. */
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

  const override = input.userStatusOverride;
  if (override && override.setAt.getTime() >= last) return override.status;

  if (!input.lastMessageFromMe && input.responseExpectation === "from_me") return "needs_reply";
  if (input.lastMessageFromMe && input.responseExpectation === "from_others") {
    const due = input.followUpDueAt?.getTime() ?? last + input.followUpDays * DAY_MS;
    return input.now.getTime() > due ? "follow_up_due" : "waiting";
  }
  return "fyi";
}
