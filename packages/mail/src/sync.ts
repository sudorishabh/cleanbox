import { schema, type Database } from "@clearbox/db";
import { ProviderError, type MailProvider } from "@clearbox/providers";
import type { Provider } from "@clearbox/shared";
import type { KeyRing } from "@clearbox/shared/crypto";
import { eq } from "drizzle-orm";
import { saveThread } from "./store";
import { mailboxContext } from "./tokens";

export interface SyncDeps {
  db: Database;
  /** By mailbox provider; Outlook joins in Milestone 6. */
  providers: Partial<Record<Provider, MailProvider>>;
  tokenKeys: KeyRing;
  contentKeys: KeyRing;
  now?: () => Date;
  /** Threads per provider page. */
  pageSize?: number;
  /** Threads fetched in parallel within a page. */
  concurrency?: number;
}

/**
 * One page of a sync, small enough to retry on its own. "initial" reads the last
 * INITIAL_SYNC_DAYS after connecting and reports progress; "recent" re-reads threads
 * changed since shortly before the last sync (Sync now, until push arrives in M3).
 */
export interface SyncJob {
  mailboxId: string;
  kind: "initial" | "recent";
  since: string;
  pageToken?: string;
  processed: number;
  estimatedTotal?: number;
  /** The lock token of the chain this page belongs to (set by runSyncJob). */
  lock?: string;
}

export type SyncPageResult = { next: SyncJob } | { done: true } | { stopped: "missing" | "disconnected" };

export const SYNC_FAILED_MESSAGE = "Syncing stopped because of an error. Try Sync now.";

async function followUpDaysFor(db: Database, userId: string): Promise<number> {
  const [row] = await db.select({ data: schema.settings.data }).from(schema.settings).where(eq(schema.settings.userId, userId));
  const days = row?.data?.defaultFollowUpDays;
  return typeof days === "number" && days > 0 ? days : 3;
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

export async function syncPage(deps: SyncDeps, job: SyncJob): Promise<SyncPageResult> {
  const now = deps.now?.() ?? new Date();
  const { db } = deps;
  const [mailbox] = await db.select().from(schema.mailboxes).where(eq(schema.mailboxes.id, job.mailboxId));
  if (!mailbox) return { stopped: "missing" };
  if (mailbox.syncState === "disconnected") return { stopped: "disconnected" };

  const provider = deps.providers[mailbox.provider];
  if (!provider) throw new Error(`No ${mailbox.provider} client is configured`);
  const ctx = mailboxContext({ db, tokenKeys: deps.tokenKeys, provider }, mailbox);
  const first = !job.pageToken && job.processed === 0;
  if (first) {
    // The starting point for incremental sync (M3), taken before reading so nothing is missed.
    const cursor = job.kind === "initial" ? await provider.currentCursor(ctx) : mailbox.historyCursor;
    await db
      .update(schema.mailboxes)
      .set({
        syncState: "syncing",
        syncError: null,
        historyCursor: cursor,
        syncProgress: job.kind === "initial" ? { percent: 0, label: "Reading your folders" } : null,
      })
      .where(eq(schema.mailboxes.id, mailbox.id));
  }

  const page = await provider.listThreadIds(ctx, {
    since: new Date(job.since),
    pageToken: job.pageToken,
    pageSize: deps.pageSize ?? 50,
  });
  const saveCtx = {
    db,
    contentKeys: deps.contentKeys,
    mailbox: { id: mailbox.id, userId: mailbox.userId, email: mailbox.email },
    followUpDays: await followUpDaysFor(db, mailbox.userId),
    now,
  };
  await mapLimit(page.items, deps.concurrency ?? 4, async (providerThreadId) => {
    try {
      await saveThread(saveCtx, providerThreadId, await provider.getThread(ctx, providerThreadId));
    } catch (error) {
      // Deleted between listing and reading.
      if (error instanceof ProviderError && error.code === "not-found") await saveThread(saveCtx, providerThreadId, []);
      else throw error;
    }
  });

  const processed = job.processed + page.items.length;
  const estimatedTotal = Math.max(job.estimatedTotal ?? page.estimatedTotal ?? processed, processed);

  if (page.nextPageToken) {
    if (job.kind === "initial") {
      const percent = Math.min(99, Math.round((processed / estimatedTotal) * 100));
      await db
        .update(schema.mailboxes)
        .set({ syncProgress: { percent, label: `Read ${processed} of about ${estimatedTotal} conversations` } })
        .where(eq(schema.mailboxes.id, mailbox.id));
    }
    return { next: { ...job, pageToken: page.nextPageToken, processed, estimatedTotal } };
  }

  await db
    .update(schema.mailboxes)
    .set({ syncState: "synced", syncError: null, syncProgress: null, lastSyncedAt: now })
    .where(eq(schema.mailboxes.id, mailbox.id));
  return { done: true };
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
