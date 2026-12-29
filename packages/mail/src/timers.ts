import { schema, type Database } from "@clearbox/db";
import { detectStatus, nextStatusChangeAt, type ActionStatus, type StatusInput } from "@clearbox/shared";
import { and, asc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import type { Redis } from "ioredis";
import { publishEvent } from "./events";
import { followUpDaysFor, openFollowUps } from "./follow-ups";
import { notify } from "./notifications";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;

type ThreadRow = typeof schema.threads.$inferSelect;
type ClassificationRow = typeof schema.classifications.$inferSelect;

/** What detectStatus needs, from the stored thread, its classification and its open follow-up. */
export function statusInputOf(
  thread: ThreadRow,
  c: Pick<ClassificationRow, "responseExpectation" | "statusOverride" | "statusOverrideAt">,
  followUpDueAt: Date | null,
  followUpDays: number,
  now: Date,
): StatusInput {
  return {
    inInbox: thread.inInbox,
    doneAt: thread.doneAt,
    providerSpam: thread.providerSpam,
    snoozedUntil: thread.snoozedUntil,
    now,
    lastMessageFromMe: thread.lastMessageFromMe,
    lastMessageAt: thread.lastMessageAt,
    responseExpectation: c.responseExpectation as StatusInput["responseExpectation"],
    followUpDays,
    followUpDueAt,
    userStatusOverride:
      c.statusOverride && c.statusOverrideAt ? { status: c.statusOverride as ActionStatus, setAt: c.statusOverrideAt } : null,
  };
}

/**
 * Recomputes the status and the next check time of threads from what's stored, after a
 * timer, an edit or a follow-up change. Returns the threads whose status changed.
 */
export async function recheckThreads(
  db: Db,
  threadIds: string[],
  now: Date,
): Promise<{ threadId: string; userId: string; status: ActionStatus }[]> {
  if (threadIds.length === 0) return [];
  const rows = await db
    .select({ t: schema.threads, c: schema.classifications })
    .from(schema.threads)
    .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
    .where(inArray(schema.threads.id, threadIds));
  const followUps = await openFollowUps(db, threadIds);
  const days = new Map<string, number>();
  for (const userId of new Set(rows.map((r) => r.t.userId))) days.set(userId, await followUpDaysFor(db, userId));

  const changed: { threadId: string; userId: string; status: ActionStatus }[] = [];
  for (const { t, c } of rows) {
    const input = statusInputOf(t, c, followUps.get(t.id)?.dueAt ?? null, days.get(t.userId)!, now);
    const status = detectStatus(input);
    const nextCheckAt = nextStatusChangeAt(input);
    if (status === c.status && nextCheckAt?.getTime() === c.nextCheckAt?.getTime()) continue;
    await db.update(schema.classifications).set({ status, nextCheckAt }).where(eq(schema.classifications.threadId, t.id));
    if (status !== c.status) changed.push({ threadId: t.id, userId: t.userId, status });
  }
  return changed;
}

/** Threads re-checked per sweep; the next sweep takes the rest. */
const SWEEP_LIMIT = 500;

export interface TimerResult {
  woken: number;
  followUpsDue: number;
  statusesChanged: number;
}

/**
 * Fires every timer that is due: snoozes end, follow-ups the user asked for fall due, and
 * waits pass the follow-up setting. The database is the only record of a timer, so a
 * worker restart or an emptied Redis loses nothing: the next sweep finds what's due.
 * Each change is a conditional update, so two sweeps at once notify once.
 */
export async function fireDueTimers(deps: { db: Database; redis?: Redis }, now: Date): Promise<TimerResult> {
  const { db } = deps;
  const due = await db
    .select({ threadId: schema.classifications.threadId })
    .from(schema.classifications)
    .where(and(isNotNull(schema.classifications.nextCheckAt), lte(schema.classifications.nextCheckAt, now)))
    .orderBy(asc(schema.classifications.nextCheckAt))
    .limit(SWEEP_LIMIT);
  const threadIds = new Set(due.map((d) => d.threadId));

  // Snoozes ending. A "Reminder" status set with the snooze ends with it.
  const woken = threadIds.size
    ? await db
        .update(schema.threads)
        .set({ snoozedUntil: null, updatedAt: now })
        .where(and(inArray(schema.threads.id, [...threadIds]), lte(schema.threads.snoozedUntil, now)))
        .returning({ id: schema.threads.id, userId: schema.threads.userId })
    : [];
  if (woken.length) {
    await db
      .update(schema.classifications)
      .set({ statusOverride: null, statusOverrideAt: null })
      .where(
        and(
          inArray(
            schema.classifications.threadId,
            woken.map((w) => w.id),
          ),
          eq(schema.classifications.statusOverride, "reminder"),
        ),
      );
  }

  // Follow-ups the user asked for, falling due.
  const fallingDue = await db
    .update(schema.followUps)
    .set({ state: "due" })
    .where(
      inArray(
        schema.followUps.id,
        db
          .select({ id: schema.followUps.id })
          .from(schema.followUps)
          .where(and(eq(schema.followUps.state, "pending"), lte(schema.followUps.dueAt, now)))
          .limit(SWEEP_LIMIT),
      ),
    )
    .returning({ threadId: schema.followUps.threadId, userId: schema.followUps.userId });
  for (const f of fallingDue) threadIds.add(f.threadId);

  const changed = await recheckThreads(db, [...threadIds], now);

  for (const w of woken) await notify(deps, w.userId, "snooze_wake", w.id);
  for (const f of fallingDue) await notify(deps, f.userId, "follow_up_due", f.threadId);
  if (deps.redis) {
    const byUser = new Map<string, Set<string>>();
    for (const x of [...changed.map((c) => ({ userId: c.userId, id: c.threadId })), ...woken]) {
      byUser.set(x.userId, (byUser.get(x.userId) ?? new Set()).add(x.id));
    }
    for (const [userId, ids] of byUser) await publishEvent(deps.redis, userId, { type: "threads.changed", threadIds: [...ids], removedIds: [] });
  }
  return { woken: woken.length, followUpsDue: fallingDue.length, statusesChanged: changed.length };
}

