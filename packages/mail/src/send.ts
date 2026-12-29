import { schema } from "@clearbox/db";
import { ProviderError, type OutgoingMime, type ProviderContext, type MailProvider } from "@clearbox/providers";
import { and, asc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import type { Redis } from "ioredis";
import { setFollowUp } from "./follow-ups";
import { notify } from "./notifications";
import { recheckThreads } from "./timers";
import { loadMailbox, refreshThreads, type SyncDeps } from "./sync";
import { markDisconnected, type MailboxRow } from "./tokens";

/** A message written in Clearbox. Validated by the caller; the content is never stored or logged. */
export interface SendInput {
  mailboxId: string;
  /** Set for a reply: the Clearbox thread it belongs to. */
  threadId?: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyText: string;
  /** "Remind me if no reply in N days": a follow-up is set once the message is sent. */
  remindAfterDays?: number;
}

/** Why a send was refused before reaching the provider. */
export class SendError extends Error {
  constructor(readonly code: "not_found" | "reconnect_required") {
    super(code);
    this.name = "SendError";
  }
}

/** Only the last few ids go in References; mail apps need no more to thread a reply. */
const MAX_REFERENCES = 20;

interface Ready {
  mailbox: MailboxRow;
  provider: MailProvider;
  ctx: ProviderContext;
  mime: OutgoingMime;
}

/** Checks the mailbox and thread belong to the user, and builds the message. */
async function prepare(deps: SyncDeps, userId: string, input: SendInput): Promise<Ready> {
  const [owned] = await deps.db
    .select({ id: schema.mailboxes.id })
    .from(schema.mailboxes)
    .where(and(eq(schema.mailboxes.id, input.mailboxId), eq(schema.mailboxes.userId, userId)));
  if (!owned) throw new SendError("not_found");
  const loaded = await loadMailbox(deps, input.mailboxId);
  if (loaded.stopped === "missing") throw new SendError("not_found");
  if (loaded.stopped === "disconnected") throw new SendError("reconnect_required");
  const { mailbox, provider, ctx } = loaded;

  let reply: OutgoingMime["reply"];
  if (input.threadId) {
    const [thread] = await deps.db
      .select({ providerThreadId: schema.threads.providerThreadId })
      .from(schema.threads)
      .where(and(eq(schema.threads.id, input.threadId), eq(schema.threads.userId, userId), eq(schema.threads.mailboxId, mailbox.id)));
    if (!thread) throw new SendError("not_found");
    const ids = (
      await deps.db
        .select({ id: schema.messages.internetMessageId })
        .from(schema.messages)
        .where(and(eq(schema.messages.threadId, input.threadId), isNotNull(schema.messages.internetMessageId)))
        .orderBy(asc(schema.messages.sentAt))
    ).map((m) => m.id!);
    reply = { providerThreadId: thread.providerThreadId, inReplyTo: ids.at(-1), references: ids.slice(-MAX_REFERENCES) };
  }

  const mime: OutgoingMime = {
    from: { name: mailbox.displayName, email: mailbox.email },
    to: input.to,
    cc: input.cc,
    subject: input.subject,
    text: input.bodyText,
    ...(reply ? { reply } : {}),
  };
  return { mailbox, provider, ctx, mime };
}

/** Reads the sent conversation into Clearbox. The mail is already sent, so a failure here only waits for the next poll. */
async function readBack(deps: SyncDeps, mailboxId: string, providerThreadId: string): Promise<string | null> {
  try {
    const [id] = await refreshThreads(deps, mailboxId, [providerThreadId]);
    return id ?? null;
  } catch {
    return null;
  }
}

/** Sets the follow-up asked for at sending. Best effort: the message is already sent. */
async function remindIfNoReply(deps: SyncDeps, userId: string, threadId: string | null, days: number | null | undefined) {
  if (!threadId || !days) return;
  const now = deps.now?.() ?? new Date();
  try {
    if (await setFollowUp(deps.db, userId, threadId, days, now)) await recheckThreads(deps.db, [threadId], now);
  } catch {
    // The reminder is lost, not the message; the user can set it again from the thread.
  }
}

/** Sends now. Returns the Clearbox thread, when it could be read back straight away. */
export async function sendNow(deps: SyncDeps, userId: string, input: SendInput): Promise<{ threadId: string | null }> {
  const { mailbox, provider, ctx, mime } = await prepare(deps, userId, input);
  try {
    const sent = await provider.send(ctx, mime);
    const threadId = (await readBack(deps, mailbox.id, sent.providerThreadId)) ?? input.threadId ?? null;
    await remindIfNoReply(deps, userId, threadId, input.remindAfterDays);
    return { threadId };
  } catch (error) {
    if (error instanceof ProviderError && error.code === "auth-revoked") {
      await markDisconnected(deps.db, mailbox.id);
      throw new SendError("reconnect_required");
    }
    throw error;
  }
}

/**
 * Send later: saves the message as a draft at the provider and records when to send it.
 * Clearbox keeps only the draft id and the time; the caller queues the send job.
 */
export async function scheduleSend(
  deps: SyncDeps,
  userId: string,
  input: SendInput & { sendAt: Date },
): Promise<{ id: string; sendAt: Date }> {
  const { mailbox, provider, ctx, mime } = await prepare(deps, userId, input);
  let providerDraftId: string;
  try {
    ({ providerDraftId } = await provider.createDraft(ctx, mime));
  } catch (error) {
    if (error instanceof ProviderError && error.code === "auth-revoked") {
      await markDisconnected(deps.db, mailbox.id);
      throw new SendError("reconnect_required");
    }
    throw error;
  }
  const [row] = await deps.db
    .insert(schema.scheduledSends)
    .values({
      userId,
      mailboxId: mailbox.id,
      providerDraftId,
      sendAt: input.sendAt,
      threadId: input.threadId ?? null,
      remindAfterDays: input.remindAfterDays ?? null,
      state: "scheduled",
    })
    .returning({ id: schema.scheduledSends.id, sendAt: schema.scheduledSends.sendAt });
  return row!;
}

/** Stops a scheduled send; the draft stays in the user's Drafts folder. False if it's already sent, sending or gone. */
export async function cancelScheduledSend(deps: Pick<SyncDeps, "db">, userId: string, id: string): Promise<boolean> {
  const canceled = await deps.db
    .update(schema.scheduledSends)
    .set({ state: "canceled" })
    .where(and(eq(schema.scheduledSends.id, id), eq(schema.scheduledSends.userId, userId), eq(schema.scheduledSends.state, "scheduled")))
    .returning({ id: schema.scheduledSends.id });
  return canceled.length > 0;
}

export interface SendJob {
  scheduledSendId: string;
}

export type SendRunResult = "sent" | "canceled" | "failed" | "skipped";

type SendDeps = SyncDeps & { redis: Redis };

/**
 * Sends a scheduled draft. The draft is sent as it is now, so edits the user made in
 * Gmail count. Thrown errors are retried; failSendJob handles the last attempt.
 */
export async function runSendJob(deps: SendDeps, job: SendJob): Promise<SendRunResult> {
  // Claims the send, so one canceled meanwhile is left alone. "sending" is a retry of an attempt that crashed.
  const [row] = await deps.db
    .update(schema.scheduledSends)
    .set({ state: "sending" })
    .where(and(eq(schema.scheduledSends.id, job.scheduledSendId), inArray(schema.scheduledSends.state, ["scheduled", "sending"])))
    .returning();
  if (!row) return "skipped";
  const attempts = row.attempts + 1;
  const set = (values: Partial<typeof schema.scheduledSends.$inferInsert>) =>
    deps.db.update(schema.scheduledSends).set({ attempts, ...values }).where(eq(schema.scheduledSends.id, row.id));

  const loaded = await loadMailbox(deps, row.mailboxId);
  if (loaded.stopped === "missing") return "skipped";
  if (loaded.stopped === "disconnected") {
    await set({ state: "failed", lastErrorCode: "auth-revoked" });
    await notify(deps, row.userId, "send_later_failed", row.threadId);
    return "failed";
  }

  try {
    const sent = await loaded.provider.sendDraft(loaded.ctx, row.providerDraftId);
    await set({ state: "sent", lastErrorCode: null });
    const threadId = await readBack(deps, row.mailboxId, sent.providerThreadId);
    if (threadId && !row.threadId) await set({ threadId });
    await remindIfNoReply(deps, row.userId, threadId ?? row.threadId, row.remindAfterDays);
    return "sent";
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.code === "not-found") {
      // The user deleted the draft. (If an earlier attempt crashed after sending, it shows in Sent.)
      await set({ state: "canceled", lastErrorCode: error.code });
      await notify(deps, row.userId, "send_later_draft_missing", row.threadId);
      return "canceled";
    }
    if (error.code === "auth-revoked") {
      await markDisconnected(deps.db, row.mailboxId);
      await set({ state: "failed", lastErrorCode: error.code });
      await notify(deps, row.userId, "send_later_failed", row.threadId);
      return "failed";
    }
    // Back to scheduled while it waits for the retry, so it can still be canceled.
    await set({ state: "scheduled", lastErrorCode: error.code });
    throw error;
  }
}

/** After the last attempt: the user is told. A failed send is never silent. */
export async function failSendJob(deps: SendDeps, job: SendJob, errorCode: string) {
  const [row] = await deps.db
    .update(schema.scheduledSends)
    .set({ state: "failed", lastErrorCode: errorCode })
    .where(and(eq(schema.scheduledSends.id, job.scheduledSendId), inArray(schema.scheduledSends.state, ["scheduled", "sending"])))
    .returning({ userId: schema.scheduledSends.userId, threadId: schema.scheduledSends.threadId });
  if (row) await notify(deps, row.userId, "send_later_failed", row.threadId);
}

/** Scheduled sends past their time whose job may have been lost (Redis emptied, or queuing failed). */
export async function overdueSends(deps: Pick<SyncDeps, "db">, before: Date): Promise<string[]> {
  const rows = await deps.db
    .select({ id: schema.scheduledSends.id })
    .from(schema.scheduledSends)
    .where(and(eq(schema.scheduledSends.state, "scheduled"), lte(schema.scheduledSends.sendAt, before)))
    .limit(100);
  return rows.map((r) => r.id);
}
