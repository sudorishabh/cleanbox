import { ProviderError } from "@clearbox/providers";
import type { Redis } from "ioredis";
import { schema } from "@clearbox/db";
import { eq } from "drizzle-orm";
import { markSyncFailed, syncPage, syncWindowDays, type SyncDeps, type SyncJob } from "./sync";
import { markDisconnected } from "./tokens";

/** Long enough for one slow page; each page extends it, so a crashed chain frees the mailbox soon after. */
const LOCK_TTL_MS = 10 * 60 * 1000;
const lockKey = (mailboxId: string) => `cb:lock:sync:${mailboxId}`;

// Takes the lock if it's free, or keeps it if this chain already holds it.
const ACQUIRE = `
local v = redis.call('get', KEYS[1])
if v == false then redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2]) return 1 end
if v == ARGV[1] then redis.call('pexpire', KEYS[1], ARGV[2]) return 1 end
return 0`;
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

export type SyncRunResult =
  | { outcome: "next"; next: SyncJob }
  | { outcome: "done" | "busy" | "missing" | "disconnected" };

/**
 * Runs one page of a sync under a per-mailbox lock, so two syncs of a mailbox never overlap.
 * A chain of pages holds the lock with the token of the job that started it (`job.lock`,
 * or `startToken` for that first job, stable across its retries). A sync that finds
 * another chain running is dropped: that chain is already reading the same threads.
 */
export async function runSyncJob(deps: SyncDeps & { redis: Redis }, job: SyncJob, startToken: string): Promise<SyncRunResult> {
  const token = job.lock ?? startToken;
  const key = lockKey(job.mailboxId);
  const held = await deps.redis.eval(ACQUIRE, 1, key, token, String(LOCK_TTL_MS));
  if (held !== 1) return { outcome: "busy" };

  try {
    const result = await syncPage(deps, job);
    if ("next" in result) return { outcome: "next", next: { ...result.next, lock: token } };
    if ("resync" in result) {
      // The history is gone: read the whole window again, still under this chain's lock.
      const [mailbox] = await deps.db.select({ userId: schema.mailboxes.userId }).from(schema.mailboxes).where(eq(schema.mailboxes.id, job.mailboxId));
      const days = await syncWindowDays(deps.db, mailbox!.userId, deps.defaultSyncDays ?? 90);
      const since = new Date((deps.now?.() ?? new Date()).getTime() - days * 86_400_000).toISOString();
      return { outcome: "next", next: { mailboxId: job.mailboxId, kind: "resync", since, processed: 0, lock: token } };
    }
    await releaseSyncLock(deps.redis, job.mailboxId, token);
    return { outcome: "done" in result ? "done" : result.stopped };
  } catch (error) {
    // Access was revoked or the grant no longer covers Gmail: retrying won't help.
    if (error instanceof ProviderError && error.code === "auth-revoked") {
      await markDisconnected(deps.db, job.mailboxId);
      await releaseSyncLock(deps.redis, job.mailboxId, token);
      return { outcome: "disconnected" };
    }
    // Kept for the retry; released by failSyncJob after the last attempt.
    throw error;
  }
}

export async function releaseSyncLock(redis: Redis, mailboxId: string, token: string) {
  await redis.eval(RELEASE, 1, lockKey(mailboxId), token);
}

/** After the last attempt: show the error on the mailbox and free it for the next sync. */
export async function failSyncJob(deps: { db: SyncDeps["db"]; redis: Redis }, job: SyncJob, startToken: string) {
  await markSyncFailed(deps.db, job.mailboxId);
  await releaseSyncLock(deps.redis, job.mailboxId, job.lock ?? startToken);
}
