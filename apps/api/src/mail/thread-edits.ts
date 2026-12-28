import { schema, type Database } from "@clearbox/db";
import { markPending, type ActionJob, type ActionQueue, type ThreadField } from "@clearbox/mail";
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
  thread: {
    unread: boolean;
    starred: boolean;
    snoozedUntil: string | null;
    reminderNote: string | null;
    doneAt: string | null;
    // Optional: snapshots saved before Gmail saw edits don't have them.
    inInbox?: boolean;
    providerSpam?: boolean;
  };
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

type ThreadRow = typeof schema.threads.$inferSelect;
type ProviderState = Pick<ThreadRow, "inInbox" | "providerSpam" | "unread" | "starred">;

/** What an edit changes at the provider, and the fields to send. Done is archived; spam is reported as spam. */
export function providerChange(t: ProviderState, patch: ThreadPatch): { state: Partial<ProviderState>; fields: ThreadField[] } {
  const state: Partial<ProviderState> = {};
  const fields: ThreadField[] = [];
  if (patch.unread !== undefined && patch.unread !== t.unread) {
    state.unread = patch.unread;
    fields.push("unread");
  }
  if (patch.starred !== undefined && patch.starred !== t.starred) {
    state.starred = patch.starred;
    fields.push("starred");
  }
  if (patch.type !== undefined && (patch.type === "spam") !== t.providerSpam) {
    state.providerSpam = patch.type === "spam";
    // Leaving spam puts it back in the inbox; marking spam takes it out.
    state.inInbox = !state.providerSpam;
    fields.push("spam");
  }
  // A thread in spam stays there whatever its status; only leaving spam brings it back.
  if (patch.status && !(state.providerSpam ?? t.providerSpam)) {
    const inInbox = patch.status !== "done";
    if (inInbox !== (state.inInbox ?? t.inInbox)) {
      state.inInbox = inInbox;
      fields.push("inbox");
    }
  }
  return { state, fields };
}

/** Marks the threads as having an edit on its way (sync leaves them alone), then queues the edits. */
export async function sendToProvider(redis: Redis, queue: ActionQueue, jobs: ActionJob[]) {
  for (const job of jobs) await markPending(redis, job.mailboxId, [job.providerThreadId]);
  await queue.enqueue(jobs);
}

const jobFor = (t: ThreadRow, fields: ThreadField[]): ActionJob => ({
  mailboxId: t.mailboxId,
  threadId: t.id,
  providerThreadId: t.providerThreadId,
  fields,
});

/**
 * Applies one patch to the user's threads. Status, type and priority set here are the
 * user's: sync and rules keep them. Returns the ids found and changed, and the edits the
 * provider needs (done archives, spam reports spam, read and star), for sendToProvider.
 */
export async function applyThreadPatch(
  db: Database,
  redis: Redis,
  userId: string,
  ids: string[],
  patch: ThreadPatch,
  now = new Date(),
): Promise<{ ids: string[]; jobs: ActionJob[] }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ t: schema.threads, c: schema.classifications })
      .from(schema.threads)
      .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
      .where(and(eq(schema.threads.userId, userId), inArray(schema.threads.id, ids)));
    if (rows.length === 0) return { ids: [], jobs: [] };
    const found = rows.map((r) => r.t.id);

    const undo = redis.pipeline();
    for (const { t, c } of rows) {
      const state: UndoState = {
        thread: {
          unread: t.unread,
          starred: t.starred,
          snoozedUntil: iso(t.snoozedUntil),
          reminderNote: t.reminderNote,
          doneAt: iso(t.doneAt),
          inInbox: t.inInbox,
          providerSpam: t.providerSpam,
        },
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

    // Inbox and spam differ per thread, so they're saved one by one, with the job that sends them.
    const jobs: ActionJob[] = [];
    for (const { t } of rows) {
      const change = providerChange(t, patch);
      if (change.fields.length === 0) continue;
      const { inInbox, providerSpam } = change.state;
      if (inInbox !== undefined || providerSpam !== undefined) {
        await tx.update(schema.threads).set({ inInbox, providerSpam }).where(eq(schema.threads.id, t.id));
      }
      jobs.push(jobFor(t, change.fields));
    }
    return { ids: found, jobs };
  });
}

/**
 * Undo: puts back the state saved by the last edit of each thread. Returns the ids
 * restored, and the provider edits that put Gmail back too.
 */
export async function restoreThreads(
  db: Database,
  redis: Redis,
  userId: string,
  ids: string[],
): Promise<{ restored: string[]; jobs: ActionJob[] }> {
  const saved = ids.length ? await redis.mget(...ids.map(undoKey)) : [];
  const restored: string[] = [];
  const jobs: ActionJob[] = [];
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) {
      const raw = saved[i];
      if (!raw) continue;
      const state = JSON.parse(raw) as UndoState;
      const [current] = await tx
        .select()
        .from(schema.threads)
        .where(and(eq(schema.threads.id, id), eq(schema.threads.userId, userId)));
      if (!current) continue;
      const before: ProviderState = {
        unread: state.thread.unread,
        starred: state.thread.starred,
        inInbox: state.thread.inInbox ?? current.inInbox,
        providerSpam: state.thread.providerSpam ?? current.providerSpam,
      };
      await tx
        .update(schema.threads)
        .set({
          ...before,
          snoozedUntil: date(state.thread.snoozedUntil),
          reminderNote: state.thread.reminderNote,
          doneAt: date(state.thread.doneAt),
        })
        .where(eq(schema.threads.id, id));
      const fields: ThreadField[] = [];
      if (before.unread !== current.unread) fields.push("unread");
      if (before.starred !== current.starred) fields.push("starred");
      if (before.providerSpam !== current.providerSpam) fields.push("spam");
      if (before.inInbox !== current.inInbox || fields.includes("spam")) fields.push("inbox");
      if (fields.length) jobs.push(jobFor(current, fields));
      const c = state.classification;
      await tx
        .update(schema.classifications)
        .set({ ...c, statusOverrideAt: date(c.statusOverrideAt) })
        .where(eq(schema.classifications.threadId, id));
      restored.push(id);
    }
  });
  if (restored.length) await redis.del(...restored.map(undoKey));
  return { restored, jobs };
}
