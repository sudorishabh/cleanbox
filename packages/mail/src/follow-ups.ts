import { schema, type Database } from "@clearbox/db";
import type { FollowUp } from "@clearbox/shared";
import { and, desc, eq, gte, inArray, ne, or, sql } from "drizzle-orm";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;

export const DEFAULT_FOLLOW_UP_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Resolved follow-ups stay listed this long, so the board can show them as done. */
const RESOLVED_LISTED_MS = 7 * DAY_MS;

/** The user's "follow up after N days" setting. */
export async function followUpDaysFor(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ data: schema.settings.data }).from(schema.settings).where(eq(schema.settings.userId, userId));
  const days = row?.data?.defaultFollowUpDays;
  return typeof days === "number" && days > 0 ? days : DEFAULT_FOLLOW_UP_DAYS;
}

export type FollowUpRow = typeof schema.followUps.$inferSelect;

/** The open (pending or due) follow-up of each thread that has one. */
export async function openFollowUps(db: Db, threadIds: string[]): Promise<Map<string, FollowUpRow>> {
  if (threadIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.followUps)
    .where(and(inArray(schema.followUps.threadId, threadIds), ne(schema.followUps.state, "resolved")));
  return new Map(rows.map((r) => [r.threadId, r]));
}

/**
 * A reply from someone else after the follow-up was set resolves it. Returns the follow-up
 * still open afterwards, if any.
 */
export async function resolveIfAnswered(
  tx: Db,
  threadId: string,
  lastReplyAt: Date | null,
  now: Date,
): Promise<FollowUpRow | undefined> {
  const open = (await openFollowUps(tx, [threadId])).get(threadId);
  if (!open || !lastReplyAt || lastReplyAt.getTime() <= open.createdAt.getTime()) return open;
  await tx.update(schema.followUps).set({ state: "resolved", resolvedAt: now }).where(eq(schema.followUps.id, open.id));
  return undefined;
}

export function toFollowUp(row: FollowUpRow, mailboxId: string): FollowUp {
  return {
    id: row.id,
    threadId: row.threadId,
    accountId: mailboxId,
    state: row.state,
    createdAt: row.createdAt.toISOString(),
    dueAt: row.dueAt.toISOString(),
    waitingOn: row.waitingOn,
  };
}

/** Who a reminder waits on: the first other recipient of my last message, else the first other participant. */
async function waitingOnFor(db: Db, thread: typeof schema.threads.$inferSelect) {
  const [mailbox] = await db.select({ email: schema.mailboxes.email }).from(schema.mailboxes).where(eq(schema.mailboxes.id, thread.mailboxId));
  const me = mailbox?.email.toLowerCase();
  const [mine] = await db
    .select({ to: schema.messages.toRecipients })
    .from(schema.messages)
    .where(and(eq(schema.messages.threadId, thread.id), eq(schema.messages.isFromMe, true)))
    .orderBy(desc(schema.messages.sentAt))
    .limit(1);
  return mine?.to.find((p) => p.email.toLowerCase() !== me) ?? thread.participants[0] ?? null;
}

/**
 * "Remind me if no reply in N days." Replaces the thread's open follow-up, if any. Returns
 * null when the thread isn't the user's or has nobody to wait on.
 */
export async function setFollowUp(
  db: Database,
  userId: string,
  threadId: string,
  days: number,
  now: Date,
): Promise<{ row: FollowUpRow; mailboxId: string } | null> {
  const [thread] = await db
    .select()
    .from(schema.threads)
    .where(and(eq(schema.threads.id, threadId), eq(schema.threads.userId, userId)));
  if (!thread) return null;
  const waitingOn = await waitingOnFor(db, thread);
  if (!waitingOn) return null;
  const dueAt = new Date(now.getTime() + days * DAY_MS);
  const [row] = await db
    .insert(schema.followUps)
    .values({ userId, threadId, state: "pending", dueAt, waitingOn, createdAt: now })
    .onConflictDoUpdate({
      target: schema.followUps.threadId,
      targetWhere: sql`${schema.followUps.state} <> 'resolved'`,
      set: { state: "pending", dueAt, waitingOn, createdAt: now },
    })
    .returning();
  return { row: row!, mailboxId: thread.mailboxId };
}

/** Cancels a follow-up. Returns its thread, or null when it isn't the user's. */
export async function cancelFollowUp(db: Database, userId: string, id: string): Promise<string | null> {
  const [row] = await db
    .delete(schema.followUps)
    .where(and(eq(schema.followUps.id, id), eq(schema.followUps.userId, userId)))
    .returning({ threadId: schema.followUps.threadId });
  return row?.threadId ?? null;
}

/** Open follow-ups, plus those resolved in the last week. Soonest due first. */
export async function listFollowUps(db: Database, userId: string, now: Date): Promise<FollowUp[]> {
  const rows = await db
    .select({ f: schema.followUps, mailboxId: schema.threads.mailboxId })
    .from(schema.followUps)
    .innerJoin(schema.threads, eq(schema.threads.id, schema.followUps.threadId))
    .where(
      and(
        eq(schema.followUps.userId, userId),
        or(ne(schema.followUps.state, "resolved"), gte(schema.followUps.resolvedAt, new Date(now.getTime() - RESOLVED_LISTED_MS))),
      ),
    )
    .orderBy(schema.followUps.dueAt)
    .limit(200);
  return rows.map((r) => toFollowUp(r.f, r.mailboxId));
}
