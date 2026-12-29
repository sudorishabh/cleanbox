import { schema, type Database } from "@clearbox/db";
import { ProviderError, type MailProvider, type ProviderContext } from "@clearbox/providers";
import type { Provider } from "@clearbox/shared";
import type { KeyRing } from "@clearbox/shared/crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";
import { publishEvent } from "./events";
import { followUpDaysFor } from "./follow-ups";
import type { InvitationJob } from "./meetings";
import { pendingAmong } from "./pending";
import { saveThread, type SaveContext } from "./store";
import { mailboxContext, type MailboxRow } from "./tokens";

export interface SyncDeps {
  db: Database;
  /** By mailbox provider. */
  providers: Partial<Record<Provider, MailProvider>>;
  tokenKeys: KeyRing;
  contentKeys: KeyRing;
  now?: () => Date;
  /** Threads per provider page. */
  pageSize?: number;
  /** Threads fetched in parallel within a page. */
  concurrency?: number;
  /** For pending edits and live events. Without it, sync still works (tests, scripts). */
  redis?: Redis;
  /** INITIAL_SYNC_DAYS, for a resync when the user has no setting. */
  defaultSyncDays?: number;
  /**
   * Queues AI classification for threads signals couldn't sort. `backfill` marks a first
   * sync or resync, which waits behind new mail. Absent when AI is off.
   */
  classify?: (threadIds: string[], options: { backfill: boolean; mailboxId: string; userId: string }) => Promise<void>;
  /** Queues reading new invitations into meetings. Absent outside the worker (the API's read-back after sending). */
  readInvitations?: (jobs: InvitationJob[]) => Promise<void>;
}

/**
 * One step of a sync, small enough to retry on its own.
 * - "initial" reads the last INITIAL_SYNC_DAYS after connecting and reports progress.
 * - "changes" reads what changed since the history cursor (the poll, push, and Sync now).
 * - "resync" re-reads the window when the cursor is too old, taking a new cursor first.
 * - "recent" re-reads threads active since `since`, for a mailbox without a cursor.
 */
export interface SyncJob {
  mailboxId: string;
  kind: "initial" | "recent" | "resync" | "changes";
  /** Where a listing starts; unused by "changes". */
  since: string;
  pageToken?: string;
  processed: number;
  estimatedTotal?: number;
  /** The lock token of the chain this page belongs to (set by runSyncJob). */
  lock?: string;
}

export type SyncPageResult =
  | { next: SyncJob }
  | { done: true }
  | { resync: true }
  | { stopped: "missing" | "disconnected" };

export const SYNC_FAILED_MESSAGE = "Syncing stopped because of an error. Try Sync now.";

/** The days a first sync or a resync reads: the user's setting, else the server default. */
export async function syncWindowDays(db: Database, userId: string, fallback: number): Promise<number> {
  const [row] = await db.select({ data: schema.settings.data }).from(schema.settings).where(eq(schema.settings.userId, userId));
  const days = row?.data?.initialSyncDays;
  return typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= 365 ? days : fallback;
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

export async function loadMailbox(deps: SyncDeps, mailboxId: string) {
  const [mailbox] = await deps.db.select().from(schema.mailboxes).where(eq(schema.mailboxes.id, mailboxId));
  if (!mailbox) return { stopped: "missing" as const };
  if (mailbox.syncState === "disconnected") return { stopped: "disconnected" as const };
  const provider = deps.providers[mailbox.provider];
  if (!provider) throw new Error(`No ${mailbox.provider} client is configured`);
  return { mailbox, provider, ctx: mailboxContext({ db: deps.db, tokenKeys: deps.tokenKeys, provider }, mailbox) };
}

/**
 * Re-reads threads from the provider and saves them, skipping any with an edit on its
 * way there. Tells the web app what changed.
 */
async function readThreads(
  deps: SyncDeps,
  mailbox: MailboxRow,
  provider: MailProvider,
  ctx: ProviderContext,
  providerThreadIds: string[],
  now: Date,
  backfill = false,
) {
  const pending = deps.redis ? await pendingAmong(deps.redis, mailbox.id, providerThreadIds) : new Set<string>();
  const saveCtx: SaveContext = {
    db: deps.db,
    contentKeys: deps.contentKeys,
    mailbox: { id: mailbox.id, userId: mailbox.userId, email: mailbox.email },
    followUpDays: await followUpDaysFor(deps.db, mailbox.userId),
    now,
    needsAi: (id) => toClassify.push(id),
    invitations: (threadId, ids) => invitations.push(...ids.map((providerMessageId) => ({ mailboxId: mailbox.id, threadId, providerMessageId }))),
  };
  const toClassify: string[] = [];
  const invitations: InvitationJob[] = [];
  const threadIds: string[] = [];
  const removedIds: string[] = [];
  const remove = async (providerThreadId: string) => {
    const [row] = await deps.db
      .select({ id: schema.threads.id })
      .from(schema.threads)
      .where(and(eq(schema.threads.mailboxId, mailbox.id), eq(schema.threads.providerThreadId, providerThreadId)));
    await saveThread(saveCtx, providerThreadId, []);
    if (row) removedIds.push(row.id);
  };
  await mapLimit(
    providerThreadIds.filter((id) => !pending.has(id)),
    deps.concurrency ?? 4,
    async (providerThreadId) => {
      let messages;
      try {
        messages = await provider.getThread(ctx, providerThreadId);
      } catch (error) {
        // Deleted between listing and reading.
        if (error instanceof ProviderError && error.code === "not-found") return remove(providerThreadId);
        throw error;
      }
      if (messages.length === 0) return remove(providerThreadId);
      const id = await saveThread(saveCtx, providerThreadId, messages);
      if (id) threadIds.push(id);
    },
  );
  if (deps.redis && threadIds.length + removedIds.length > 0) {
    await publishEvent(deps.redis, mailbox.userId, { type: "threads.changed", threadIds, removedIds });
  }
  if (deps.classify && toClassify.length > 0) {
    await deps.classify(toClassify, { backfill, mailboxId: mailbox.id, userId: mailbox.userId });
  }
  if (deps.readInvitations && invitations.length > 0) await deps.readInvitations(invitations);
  return { threadIds };
}

/**
 * Re-reads some threads of a mailbox now, outside any sync chain: after sending, or to
 * show the provider's state again when an edit couldn't reach it. Returns the thread ids saved.
 */
export async function refreshThreads(deps: SyncDeps, mailboxId: string, providerThreadIds: string[]): Promise<string[]> {
  const loaded = await loadMailbox(deps, mailboxId);
  if (loaded.stopped) return [];
  const { threadIds } = await readThreads(deps, loaded.mailbox, loaded.provider, loaded.ctx, providerThreadIds, deps.now?.() ?? new Date());
  return threadIds;
}

async function setMailbox(deps: SyncDeps, mailbox: MailboxRow, values: Partial<typeof schema.mailboxes.$inferInsert>) {
  await deps.db.update(schema.mailboxes).set(values).where(eq(schema.mailboxes.id, mailbox.id));
  if (deps.redis) await publishEvent(deps.redis, mailbox.userId, { type: "mailbox.updated", mailboxId: mailbox.id });
}

export async function syncPage(deps: SyncDeps, job: SyncJob): Promise<SyncPageResult> {
  if (job.kind === "changes") return syncChanges(deps, job.mailboxId);
  const now = deps.now?.() ?? new Date();
  const loaded = await loadMailbox(deps, job.mailboxId);
  if (loaded.stopped) return { stopped: loaded.stopped };
  const { mailbox, provider, ctx } = loaded;

  if (!job.pageToken && job.processed === 0) {
    // The starting point for "changes", taken before reading so nothing is missed in between.
    const cursor = job.kind === "recent" ? mailbox.historyCursor : await provider.currentCursor(ctx, { since: new Date(job.since) });
    await setMailbox(deps, mailbox, {
      syncState: "syncing",
      syncError: null,
      historyCursor: cursor,
      syncProgress: job.kind === "initial" ? { percent: 0, label: "Reading your folders" } : null,
    });
  }

  const page = await provider.listThreadIds(ctx, {
    since: new Date(job.since),
    pageToken: job.pageToken,
    pageSize: deps.pageSize ?? 50,
  });
  await readThreads(deps, mailbox, provider, ctx, page.items, now, job.kind === "initial" || job.kind === "resync");

  const processed = job.processed + page.items.length;
  const estimatedTotal = Math.max(job.estimatedTotal ?? page.estimatedTotal ?? processed, processed);

  if (page.nextPageToken) {
    if (job.kind === "initial") {
      const percent = Math.min(99, Math.round((processed / estimatedTotal) * 100));
      await setMailbox(deps, mailbox, {
        syncProgress: { percent, label: `Read ${processed} of about ${estimatedTotal} conversations` },
      });
    }
    return { next: { ...job, pageToken: page.nextPageToken, processed, estimatedTotal } };
  }

  await setMailbox(deps, mailbox, { syncState: "synced", syncError: null, syncProgress: null, lastSyncedAt: now });
  return { done: true };
}

/**
 * Reads what changed since the mailbox's history cursor and moves the cursor on. Quiet:
 * a poll doesn't show "Syncing" unless something was wrong before. A cursor the provider
 * no longer has asks for a resync.
 */
export async function syncChanges(deps: SyncDeps, mailboxId: string): Promise<SyncPageResult> {
  const now = deps.now?.() ?? new Date();
  const loaded = await loadMailbox(deps, mailboxId);
  if (loaded.stopped) return { stopped: loaded.stopped };
  const { mailbox, provider, ctx } = loaded;
  // No cursor, or a first sync that never finished: the window itself was never fully read.
  if (!mailbox.historyCursor || !mailbox.lastSyncedAt) return { resync: true };

  const changes = await provider.getChanges(ctx, mailbox.historyCursor);
  if (changes.kind === "resync-required") return { resync: true };
  const removedFrom = await threadsOfMessages(deps.db, mailbox.id, changes.removedMessageIds ?? []);
  await readThreads(deps, mailbox, provider, ctx, [...new Set([...changes.providerThreadIds, ...removedFrom])], now);

  const recovering = mailbox.syncState !== "synced";
  if (recovering) {
    await setMailbox(deps, mailbox, {
      historyCursor: changes.nextCursor,
      lastSyncedAt: now,
      syncState: "synced",
      syncError: null,
      syncProgress: null,
    });
  } else {
    await deps.db
      .update(schema.mailboxes)
      .set({ historyCursor: changes.nextCursor, lastSyncedAt: now })
      .where(eq(schema.mailboxes.id, mailbox.id));
  }
  return { done: true };
}

/**
 * The provider threads that messages deleted at the provider belonged to. Graph names only
 * the message; re-reading its thread drops it, or the whole thread if it was the last.
 */
async function threadsOfMessages(db: Database, mailboxId: string, providerMessageIds: string[]): Promise<string[]> {
  if (providerMessageIds.length === 0) return [];
  const rows = await db
    .selectDistinct({ providerThreadId: schema.threads.providerThreadId })
    .from(schema.messages)
    .innerJoin(schema.threads, eq(schema.messages.threadId, schema.threads.id))
    .where(and(eq(schema.threads.mailboxId, mailboxId), inArray(schema.messages.providerMessageId, providerMessageIds)));
  return rows.map((r) => r.providerThreadId);
}

/** After the last retry: the mailbox shows an error the user can act on. Auth problems were already handled. */
export async function markSyncFailed(db: Database, mailboxId: string) {
  const [mailbox] = await db.select({ syncState: schema.mailboxes.syncState }).from(schema.mailboxes).where(eq(schema.mailboxes.id, mailboxId));
  if (!mailbox || mailbox.syncState === "disconnected") return;
  await db
    .update(schema.mailboxes)
    .set({ syncState: "error", syncError: SYNC_FAILED_MESSAGE, syncProgress: null })
    .where(eq(schema.mailboxes.id, mailboxId));
}
