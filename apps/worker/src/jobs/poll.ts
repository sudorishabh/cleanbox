import type { SendJob, SyncJob } from "@clearbox/mail";

export interface PollDeps {
  mailboxesToPoll(): Promise<string[]>;
  overdueSends(before: Date): Promise<string[]>;
  enqueueSync(job: SyncJob): Promise<void>;
  scheduleSend(job: SendJob, sendAt: Date): Promise<void>;
  now?: () => Date;
}

/** A send this late has missed its own job: its delay ended a minute ago. */
const OVERDUE_AFTER_MS = 60_000;

/**
 * The one-minute tick. Queues a "changes" sync per mailbox (deduplicated per mailbox,
 * so a slow one never piles up), and re-queues Send later jobs that were lost.
 */
export async function pollMailboxes(deps: PollDeps) {
  const now = deps.now?.() ?? new Date();
  const mailboxes = await deps.mailboxesToPoll();
  for (const mailboxId of mailboxes) await deps.enqueueSync({ mailboxId, kind: "changes", since: "", processed: 0 });
  const overdue = await deps.overdueSends(new Date(now.getTime() - OVERDUE_AFTER_MS));
  for (const scheduledSendId of overdue) await deps.scheduleSend({ scheduledSendId }, now);
  return { mailboxes: mailboxes.length, overdueSends: overdue.length };
}
