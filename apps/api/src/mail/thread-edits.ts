import { schema, type Database } from "@clearbox/db";
import { ACTION_STATUSES, EMAIL_TYPES, PRIORITY_LEVELS, type ThreadPatch } from "@clearbox/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";

/** How long Undo can restore an edit. The toast offering it lasts seconds; this leaves room. */
const UNDO_TTL_SECONDS = 600;
const undoKey = (threadId: string) => `cb:undo:${threadId}`;

/** A score that matches each level, as the mock service uses, for priorities the user sets. */
const PRIORITY_SCORE = { high: 85, medium: 50, low: 15 } as const;

export const ThreadPatchSchema = z
  .object({
    status: z.enum(ACTION_STATUSES).optional(),
    type: z.enum(EMAIL_TYPES).nullable().optional(),
    // Labels stay in local settings until they move to the server; accepted and ignored for now.
    labelIds: z.array(z.string().max(64)).max(50).optional(),
    unread: z.boolean().optional(),
    starred: z.boolean().optional(),
    snoozedUntil: z.iso.datetime({ offset: true }).optional(),
    reminderNote: z.string().max(500).optional(),
    priorityLevel: z.enum(PRIORITY_LEVELS).optional(),
  })
  .strict();

/** Everything an edit can change, as it was before: what Undo puts back. No email content. */
interface UndoState {
  thread: { unread: boolean; starred: boolean; snoozedUntil: string | null; reminderNote: string | null; doneAt: string | null };
  classification: {
    status: string;
    type: string | null;
    priorityLevel: string;
    priorityScore: number;
    priorityReasons: string[];
    userLockedType: boolean;
    userLockedPriority: boolean;
    statusOverride: string | null;
    statusOverrideAt: string | null;
  };
}

const iso = (d: Date | null) => d?.toISOString() ?? null;
const date = (s: string | null) => (s ? new Date(s) : null);

/**
 * Applies one patch to the user's threads, in Clearbox only (Gmail sees edits from M3).
 * Status, type and priority set here are the user's: sync and rules keep them.
 * Returns the ids that were found and changed.
 */
export async function applyThreadPatch(
  db: Database,
  redis: Redis,
  userId: string,
  ids: string[],
  patch: ThreadPatch,
  now = new Date(),
): Promise<string[]> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ t: schema.threads, c: schema.classifications })
      .from(schema.threads)
      .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
      .where(and(eq(schema.threads.userId, userId), inArray(schema.threads.id, ids)));
    if (rows.length === 0) return [];
    const found = rows.map((r) => r.t.id);

    const undo = redis.pipeline();
    for (const { t, c } of rows) {
      const state: UndoState = {
        thread: { unread: t.unread, starred: t.starred, snoozedUntil: iso(t.snoozedUntil), reminderNote: t.reminderNote, doneAt: iso(t.doneAt) },
        classification: {
          status: c.status,
          type: c.type,
          priorityLevel: c.priorityLevel,
          priorityScore: c.priorityScore,
          priorityReasons: c.priorityReasons,
          userLockedType: c.userLockedType,
          userLockedPriority: c.userLockedPriority,
          statusOverride: c.statusOverride,
          statusOverrideAt: iso(c.statusOverrideAt),
        },
      };
      undo.set(undoKey(t.id), JSON.stringify(state), "EX", UNDO_TTL_SECONDS);
    }
    await undo.exec();

    const thread: Partial<typeof schema.threads.$inferInsert> = {};
    const classification: Partial<typeof schema.classifications.$inferInsert> = {};
    if (patch.unread !== undefined) thread.unread = patch.unread;
    if (patch.starred !== undefined) thread.starred = patch.starred;
    if (patch.snoozedUntil !== undefined) thread.snoozedUntil = new Date(patch.snoozedUntil);
    if (patch.reminderNote !== undefined) thread.reminderNote = patch.reminderNote;

    if (patch.status) {
      Object.assign(classification, { status: patch.status, statusOverride: patch.status, statusOverrideAt: now });
      thread.doneAt = patch.status === "done" ? now : null;
      if (patch.status !== "reminder") {
        thread.snoozedUntil = null;
        thread.reminderNote = null;
      }
    }
    if (patch.type !== undefined) Object.assign(classification, { type: patch.type, userLockedType: true });
    if (patch.priorityLevel) {
      Object.assign(classification, {
        priorityLevel: patch.priorityLevel,
        priorityScore: PRIORITY_SCORE[patch.priorityLevel],
        priorityReasons: ["Set by you"],
        userLockedPriority: true,
      });
    }

    if (Object.keys(thread).length > 0) {
      await tx.update(schema.threads).set({ ...thread, updatedAt: now }).where(inArray(schema.threads.id, found));
    }
    if (Object.keys(classification).length > 0) {
      await tx.update(schema.classifications).set(classification).where(inArray(schema.classifications.threadId, found));
    }
    return found;
  });
}

/** Undo: puts back the state saved by the last edit of each thread. Returns the ids restored. */
export async function restoreThreads(db: Database, redis: Redis, userId: string, ids: string[]): Promise<string[]> {
  const saved = ids.length ? await redis.mget(...ids.map(undoKey)) : [];
  const restored: string[] = [];
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) {
      const raw = saved[i];
      if (!raw) continue;
      const state = JSON.parse(raw) as UndoState;
      const updated = await tx
        .update(schema.threads)
        .set({
          unread: state.thread.unread,
          starred: state.thread.starred,
          snoozedUntil: date(state.thread.snoozedUntil),
          reminderNote: state.thread.reminderNote,
          doneAt: date(state.thread.doneAt),
        })
        .where(and(eq(schema.threads.id, id), eq(schema.threads.userId, userId)))
        .returning({ id: schema.threads.id });
      if (updated.length === 0) continue;
      const c = state.classification;
      await tx
        .update(schema.classifications)
        .set({ ...c, statusOverrideAt: date(c.statusOverrideAt) })
        .where(eq(schema.classifications.threadId, id));
      restored.push(id);
    }
  });
  if (restored.length) await redis.del(...restored.map(undoKey));
  return restored;
}
