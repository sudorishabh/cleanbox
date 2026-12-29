import { LlmError } from "@clearbox/ai";
import type { ClassifyJob, ClassifyOutcome } from "@clearbox/mail";
import { DelayedError, RateLimitError, UnrecoverableError, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Logger } from "pino";

export interface ClassifyProcessorDeps {
  run(job: ClassifyJob): Promise<ClassifyOutcome>;
  /** After the last attempt: mark the thread Unsure. */
  fail(job: ClassifyJob): Promise<void>;
  /** Counts a first-sync job finished, for "Sorting with AI" progress. */
  backfillDone(job: ClassifyJob): Promise<void>;
  /** Pauses the whole queue, as OpenAI asked (BullMQ's worker.rateLimit). */
  pause(ms: number): Promise<void>;
  redis: Redis;
  /** AI_CLASSIFY_MAX_PER_MINUTE_PER_USER. The global cap is the worker's limiter. */
  perUserPerMinute: number;
  attempts: number;
  now?: () => number;
  log: Logger;
}

interface JobLike {
  id?: string;
  data: ClassifyJob;
  attemptsMade: number;
  opts: { attempts?: number };
  moveToDelayed(timestamp: number, token?: string): Promise<void>;
}

const MINUTE = 60_000;

/** OpenAI won't accept these however often they're sent. */
const PERMANENT = new Set(["auth", "bad_request", "blocked"]);

export const llmErrorCode = (error: Error) =>
  error instanceof LlmError ? error.code : error instanceof UnrecoverableError ? error.message : "unknown";

/**
 * Runs classification jobs within the rate limits (design §5): one user's backlog waits
 * for the next minute rather than starving others, and a 429 from OpenAI pauses the
 * queue for its retry-after. Logs ids, outcomes and codes only.
 */
export function createClassifyProcessor(deps: ClassifyProcessorDeps) {
  const now = deps.now ?? Date.now;
  const ids = (job: JobLike) => ({ jobId: job.id, threadId: job.data.threadId, mailboxId: job.data.mailboxId });

  return {
    async process(job: JobLike, token?: string) {
      const minute = Math.floor(now() / MINUTE);
      const key = `cb:ai:rate:${job.data.userId}:${minute}`;
      const [[, used]] = (await deps.redis.multi().incr(key).expire(key, 120).exec()) as [[null, number], unknown];
      if (used > deps.perUserPerMinute) {
        await job.moveToDelayed((minute + 1) * MINUTE + Math.floor(Math.random() * 5_000), token);
        throw new DelayedError();
      }

      let outcome: ClassifyOutcome;
      try {
        outcome = await deps.run(job.data);
      } catch (error) {
        if (error instanceof LlmError && error.code === "rate_limited") {
          const wait = error.retryAfterMs ?? MINUTE;
          deps.log.warn({ ...ids(job), waitMs: wait }, "OpenAI rate limit: pausing classification");
          await deps.pause(wait);
          throw Worker.RateLimitError();
        }
        if (error instanceof LlmError && PERMANENT.has(error.code)) throw new UnrecoverableError(error.code);
        throw error;
      }
      if (job.data.backfill) await deps.backfillDone(job.data);
      deps.log.debug({ ...ids(job), outcome }, "classification done");
      return { outcome };
    },

    /** Called on every failed attempt; acts only once no retry is left. */
    async failed(job: JobLike | undefined, error: Error) {
      if (!job || error instanceof DelayedError || error instanceof RateLimitError) return;
      const final = error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? deps.attempts);
      const code = llmErrorCode(error);
      // A key OpenAI refuses fails every job the same way: say so plainly, once per job, without the key.
      const level = code === "auth" ? "error" : "warn";
      deps.log[level]({ ...ids(job), attempt: job.attemptsMade, final, type: error.name, code }, "classification failed");
      if (!final) return;
      await deps.fail(job.data);
      if (job.data.backfill) await deps.backfillDone(job.data);
    },
  };
}
