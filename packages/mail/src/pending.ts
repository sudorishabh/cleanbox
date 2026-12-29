import type { Redis } from "ioredis";

/**
 * Threads with an edit still on its way to the provider. Sync leaves them alone until
 * the edit lands, so a poll between the two can't put back the old state. The marker
 * expires on its own in case a worker dies holding it.
 */
const PENDING_TTL_SECONDS = 15 * 60;
const key = (mailboxId: string, providerThreadId: string) => `cb:pending:${mailboxId}:${providerThreadId}`;

export async function markPending(redis: Redis, mailboxId: string, providerThreadIds: string[]) {
  if (providerThreadIds.length === 0) return;
  const p = redis.pipeline();
  // A count, so two edits in a row keep the thread held until both land.
  for (const id of providerThreadIds) p.incr(key(mailboxId, id)).expire(key(mailboxId, id), PENDING_TTL_SECONDS);
  await p.exec();
}

export async function clearPending(redis: Redis, mailboxId: string, providerThreadId: string) {
  const left = await redis.decr(key(mailboxId, providerThreadId));
  if (left <= 0) await redis.del(key(mailboxId, providerThreadId));
}

/** The ids among `providerThreadIds` that have an edit pending. */
export async function pendingAmong(redis: Redis, mailboxId: string, providerThreadIds: string[]): Promise<Set<string>> {
  if (providerThreadIds.length === 0) return new Set();
  const values = await redis.mget(...providerThreadIds.map((id) => key(mailboxId, id)));
  return new Set(providerThreadIds.filter((_, i) => Number(values[i] ?? 0) > 0));
}
