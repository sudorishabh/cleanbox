import { schema } from "@clearbox/db";
import { ProviderError, type MailAction } from "@clearbox/providers";
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { clearPending } from "./pending";
import { loadMailbox, refreshThreads, type SyncDeps } from "./sync";
import { markDisconnected } from "./tokens";

/** What a thread edit in Clearbox can change at the provider. */
export type ThreadField = "inbox" | "spam" | "unread" | "starred";

/**
 * Sends a thread edit to the provider. The job names the fields that changed, not their
 * values: the values are read from the database when it runs, so jobs that retry or run
 * out of order still leave the provider matching the latest edit. Ids only, no content.
 */
export interface ActionJob {
  mailboxId: string;
  threadId: string;
  providerThreadId: string;
  fields: ThreadField[];
}

export type ActionRunResult = "applied" | "missing" | "disconnected";

type ActionDeps = SyncDeps & { redis: Redis };

interface ThreadState {
  inInbox: boolean;
  providerSpam: boolean;
  unread: boolean;
  starred: boolean;
}

/**
 * The provider actions that make a thread match its saved state for `fields`.
 * Spam goes first: marking spam also takes a thread out of the inbox, and leaving spam
 * puts it back, so the inbox action after it has the last word.
 */
export function actionsFor(thread: ThreadState, fields: ThreadField[]): MailAction[] {
  const want = new Set(fields);
  const actions: MailAction[] = [];
  if (want.has("spam")) actions.push({ kind: thread.providerSpam ? "spam" : "not-spam" });
  if (want.has("inbox") && !thread.providerSpam) actions.push({ kind: thread.inInbox ? "unarchive" : "archive" });
  if (want.has("unread")) actions.push({ kind: "read", value: !thread.unread });
  if (want.has("starred")) actions.push({ kind: "star", value: thread.starred });
  return actions;
}

/**
 * Applies one edit at the provider, then lets sync read the thread again. Thrown errors
 * are retried; the edit stays marked pending until the last attempt.
 */
export async function runActionJob(deps: ActionDeps, job: ActionJob): Promise<ActionRunResult> {
  const done = () => clearPending(deps.redis, job.mailboxId, job.providerThreadId);
  const loaded = await loadMailbox(deps, job.mailboxId);
  if (loaded.stopped) {
    await done();
    return loaded.stopped;
  }
  const [thread] = await deps.db
    .select({
      inInbox: schema.threads.inInbox,
      providerSpam: schema.threads.providerSpam,
      unread: schema.threads.unread,
      starred: schema.threads.starred,
    })
    .from(schema.threads)
    .where(and(eq(schema.threads.id, job.threadId), eq(schema.threads.mailboxId, job.mailboxId)));
  if (!thread) {
    await done();
    return "missing";
  }

  try {
    await loaded.provider.applyActions(loaded.ctx, job.providerThreadId, actionsFor(thread, job.fields));
  } catch (error) {
    if (error instanceof ProviderError && error.code === "auth-revoked") {
      await markDisconnected(deps.db, job.mailboxId);
      await done();
      return "disconnected";
    }
    // Deleted at the provider meanwhile: the next sync removes it here too.
    if (error instanceof ProviderError && error.code === "not-found") {
      await done();
      return "missing";
    }
    throw error;
  }
  await done();
  return "applied";
}

/**
 * After the last attempt: the edit never reached the provider, so the thread shows the
 * provider's state again rather than one that no longer matches it.
 */
export async function failActionJob(deps: ActionDeps, job: ActionJob) {
  await clearPending(deps.redis, job.mailboxId, job.providerThreadId);
  await refreshThreads(deps, job.mailboxId, [job.providerThreadId]);
}
