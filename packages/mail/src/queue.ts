import { ProviderError } from "@clearbox/providers";
import { QUEUES } from "@clearbox/shared";
import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { ActionJob } from "./actions";
import type { ClassifyJob } from "./ai";
import type { ExportJob } from "./export";
import type { InvitationJob } from "./meetings";
import type { SendJob } from "./send";
import type { SyncJob } from "./sync";

export const SYNC_PAGE_JOB = "sync-page";
export const SYNC_ATTEMPTS = 6;
export const ACTION_JOB = "apply-actions";
export const ACTION_ATTEMPTS = 6;
export const SEND_JOB = "send-draft";
export const CLASSIFY_JOB = "classify-thread";
export const CLASSIFY_ATTEMPTS = 5;
export const INVITATION_JOB = "read-invitation";
export const INVITATION_ATTEMPTS = 6;
export const EXPORT_JOB = "build-export";
export const EXPORT_ATTEMPTS = 3;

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

/** Thread edits on their way to the provider. Not deduplicated: each one clears its own pending mark. */
export interface ActionQueue {
  enqueue(jobs: ActionJob[]): Promise<void>;
  close(): Promise<void>;
}

export function createActionQueue(connection: Redis): ActionQueue {
  const queue = new Queue<ActionJob>(QUEUES.providerActions, { connection });
  const opts = { attempts: ACTION_ATTEMPTS, backoff: { type: "provider" }, removeOnComplete: 200, removeOnFail: 500 };
  return {
    async enqueue(jobs) {
      if (jobs.length) await queue.addBulk(jobs.map((data) => ({ name: ACTION_JOB, data, opts })));
    },
    close: () => queue.close(),
  };
}

/** Send later. One job per scheduled send, by id, so queuing it twice (the overdue sweep) is harmless. */
export interface SendQueue {
  schedule(job: SendJob, sendAt: Date, attempts: number): Promise<void>;
  close(): Promise<void>;
}

export function createSendQueue(connection: Redis, now: () => Date = () => new Date()): SendQueue {
  const queue = new Queue<SendJob>(QUEUES.send, { connection });
  return {
    async schedule(job, sendAt, attempts) {
      await queue.add(SEND_JOB, job, {
        jobId: `send-${job.scheduledSendId}`,
        delay: Math.max(0, sendAt.getTime() - now().getTime()),
        attempts,
        backoff: { type: "provider" },
        removeOnComplete: 200,
        removeOnFail: 500,
      });
    },
    close: () => queue.close(),
  };
}

/**
 * Send-later retry delay: the provider's Retry-After when it sent one, otherwise 2, 4, 8
 * and 16 minutes, so five attempts span about half an hour.
 */
export function sendBackoff(attemptsMade: number, error?: Error): number {
  if (error instanceof ProviderError && error.retryAfterMs) return Math.min(error.retryAfterMs, 15 * 60 * 1000);
  return 2 * 60 * 1000 * 2 ** Math.max(0, attemptsMade - 1);
}

/**
 * AI classification. One waiting job per thread: a second message before it runs is
 * covered, since the job reads the thread's last message when it starts. New mail
 * (priority 1) goes ahead of a first sync's backlog (priority 10).
 */
export interface ClassifyQueue {
  enqueue(jobs: ClassifyJob[]): Promise<void>;
  close(): Promise<void>;
}

export function createClassifyQueue(connection: Redis): ClassifyQueue {
  const queue = new Queue<ClassifyJob>(QUEUES.classify, { connection });
  return {
    async enqueue(jobs) {
      if (jobs.length === 0) return;
      await queue.addBulk(
        jobs.map((data) => ({
          name: CLASSIFY_JOB,
          data,
          opts: {
            attempts: CLASSIFY_ATTEMPTS,
            backoff: { type: "llm" },
            priority: data.backfill ? 10 : 1,
            removeOnComplete: 500,
            removeOnFail: 500,
            deduplication: { id: `classify-${data.threadId}` },
          },
        })),
      );
    },
    close: () => queue.close(),
  };
}

/** Retry delay for model calls: OpenAI's Retry-After when given, else 10 s doubling to 5 minutes. */
export function classifyBackoff(attemptsMade: number, error?: Error & { retryAfterMs?: number }): number {
  if (error?.retryAfterMs) return Math.min(error.retryAfterMs, 15 * 60 * 1000);
  return Math.min(10_000 * 2 ** Math.max(0, attemptsMade - 1), 5 * 60 * 1000);
}

/** Invitations to read into meetings. One job per message, so a re-read thread doesn't queue it twice. */
export interface InvitationQueue {
  enqueue(jobs: InvitationJob[]): Promise<void>;
  close(): Promise<void>;
}

export function createInvitationQueue(connection: Redis): InvitationQueue {
  const queue = new Queue<InvitationJob>(QUEUES.calendar, { connection });
  return {
    async enqueue(jobs) {
      if (jobs.length === 0) return;
      await queue.addBulk(
        jobs.map((data) => ({
          name: INVITATION_JOB,
          data,
          opts: {
            attempts: INVITATION_ATTEMPTS,
            backoff: { type: "provider" },
            removeOnComplete: 200,
            removeOnFail: 500,
            deduplication: { id: `invitation-${data.mailboxId}-${data.providerMessageId}` },
          },
        })),
      );
    },
    close: () => queue.close(),
  };
}

/** Data exports to build. Payloads are ids only. */
export interface ExportQueue {
  enqueue(job: ExportJob): Promise<void>;
  close(): Promise<void>;
}

export function createExportQueue(connection: Redis): ExportQueue {
  const queue = new Queue<ExportJob>(QUEUES.export, { connection });
  return {
    async enqueue(job) {
      await queue.add(EXPORT_JOB, job, {
        attempts: EXPORT_ATTEMPTS,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      });
    },
    close: () => queue.close(),
  };
}
