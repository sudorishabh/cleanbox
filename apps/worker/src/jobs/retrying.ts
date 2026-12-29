import { ProviderError } from "@clearbox/providers";
import { UnrecoverableError } from "bullmq";
import type { Logger } from "pino";

export interface RetryingDeps<T> {
  /** For log lines, e.g. "provider action". */
  name: string;
  run(data: T): Promise<string>;
  /** After the last attempt, with the error's code. */
  fail(data: T, errorCode: string): Promise<void>;
  /** The ids worth logging; never content. */
  ids(data: T): Record<string, string>;
  attempts: number;
  log: Logger;
}

interface JobLike<T> {
  id?: string;
  data: T;
  attemptsMade: number;
  opts: { attempts?: number };
}

/** A request the provider rejected as invalid fails the same way every time. */
const permanent = (error: unknown) => error instanceof ProviderError && error.code === "invalid-request";

export const errorCode = (error: Error) =>
  error instanceof ProviderError ? error.code : error instanceof UnrecoverableError ? error.message : "unknown";

/** Runs a job that retries on errors and hands its last failure to `fail`. Logs ids, outcomes and codes only. */
export function createRetryingProcessor<T>(deps: RetryingDeps<T>) {
  return {
    async process(job: JobLike<T>) {
      try {
        const outcome = await deps.run(job.data);
        deps.log.info({ jobId: job.id, ...deps.ids(job.data), outcome }, `${deps.name} done`);
        return { outcome };
      } catch (error) {
        if (permanent(error)) throw new UnrecoverableError((error as ProviderError).code);
        throw error;
      }
    },

    /** Called on every failed attempt; acts only once no retry is left. */
    async failed(job: JobLike<T> | undefined, error: Error) {
      if (!job) return;
      const final = error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? deps.attempts);
      deps.log.warn(
        { jobId: job.id, ...deps.ids(job.data), attempt: job.attemptsMade, final, type: error.name, code: errorCode(error) },
        `${deps.name} failed`,
      );
      if (final) await deps.fail(job.data, errorCode(error));
    },
  };
}
