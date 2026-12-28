import { isPermanentSyncError, SYNC_ATTEMPTS, type SyncJob, type SyncRunResult } from "@clearbox/mail";
import { ProviderError } from "@clearbox/providers";
import { UnrecoverableError } from "bullmq";
import type { Logger } from "pino";

export interface SyncProcessorDeps {
  run(job: SyncJob, startToken: string): Promise<SyncRunResult>;
  enqueue(job: SyncJob): Promise<void>;
  fail(job: SyncJob, startToken: string): Promise<void>;
  log: Logger;
}

interface JobLike {
  id?: string;
  data: SyncJob;
  attemptsMade: number;
  opts: { attempts?: number };
}

/**
 * One sync page per job; the next page is a new job, so a long first sync never holds a
 * worker for minutes and each page retries on its own. Logs hold ids, counts and codes only.
 */
export function createSyncProcessor(deps: SyncProcessorDeps) {
  return {
    async process(job: JobLike) {
      try {
        const result = await deps.run(job.data, job.id!);
        if (result.outcome === "next") await deps.enqueue(result.next);
        deps.log.info(
          { jobId: job.id, mailboxId: job.data.mailboxId, kind: job.data.kind, outcome: result.outcome, processed: result.outcome === "next" ? result.next.processed : undefined },
          "sync page done",
        );
        return { outcome: result.outcome };
      } catch (error) {
        if (isPermanentSyncError(error)) throw new UnrecoverableError((error as ProviderError).code);
        throw error;
      }
    },

    /** Called on every failed attempt; acts only once no retry is left. */
    async failed(job: JobLike | undefined, error: Error) {
      if (!job) return;
      const final = error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? SYNC_ATTEMPTS);
      deps.log.warn(
        {
          jobId: job.id,
          mailboxId: job.data.mailboxId,
          attempt: job.attemptsMade,
          final,
          type: error.name,
          code: error instanceof ProviderError ? error.code : undefined,
        },
        "sync page failed",
      );
      if (final) await deps.fail(job.data, job.id!);
    },
  };
}
