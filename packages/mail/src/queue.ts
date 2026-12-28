import { ProviderError } from "@clearbox/providers";
import { QUEUES } from "@clearbox/shared";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { SyncJob } from "./sync";

export const SYNC_PAGE_JOB = "sync-page";
export const SYNC_ATTEMPTS = 6;

/** Enqueues sync pages. Payloads hold ids, times and a page token: never content or tokens. */
export interface SyncQueue {
  enqueue(job: SyncJob): Promise<void>;
  close(): Promise<void>;
}

export function createSyncQueue(connection: Redis): SyncQueue {
  const queue = new Queue<SyncJob>(QUEUES.sync, { connection });
  return {
    async enqueue(job) {
      const starting = !job.lock;
      await queue.add(SYNC_PAGE_JOB, job, {
        attempts: SYNC_ATTEMPTS,
        backoff: { type: "provider" },
        removeOnComplete: 200,
        removeOnFail: 500,
        // Pressing "Sync now" repeatedly queues one start, not several.
        ...(starting ? { deduplication: { id: `sync-${job.mailboxId}-${job.kind}` } } : {}),
      });
    },
    close: () => queue.close(),
  };
}

/**
 * Retry delay: the provider's Retry-After when it sent one, otherwise exponential
 * from 5 seconds with jitter, capped at 5 minutes.
 */
export function syncBackoff(attemptsMade: number, error?: Error): number {
  if (error instanceof ProviderError && error.retryAfterMs) return Math.min(error.retryAfterMs, 15 * 60 * 1000);
  const base = Math.min(5000 * 2 ** Math.max(0, attemptsMade - 1), 5 * 60 * 1000);
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

/** Errors a retry can't fix. */
export function isPermanentSyncError(error: unknown): boolean {
  return error instanceof ProviderError && (error.code === "invalid-request" || error.code === "cursor-expired");
}
