import { schema, type Database } from "@clearbox/db";
import { ProviderError, type Invitation, type InvitationDetails } from "@clearbox/providers";
import { and, eq, isNotNull } from "drizzle-orm";
import { publishEvent } from "./events";
import { notify } from "./notifications";
import { loadMailbox, type SyncDeps } from "./sync";
import { markDisconnected } from "./tokens";

/** Read an invitation from the provider and keep its meeting. Ids only. */
export interface InvitationJob {
  mailboxId: string;
  threadId: string;
  providerMessageId: string;
}

export type InvitationRunResult = "saved" | "rescheduled" | "canceled" | "none" | "skipped";

/** Invitations in mail older than this aren't read: their meetings have mostly happened. */
export const INVITATION_MAX_AGE_DAYS = 30;

type MeetingRow = typeof schema.meetings.$inferSelect;

const person = (a: { name?: string; email: string }) => ({ name: a.name ?? a.email, email: a.email });

function fields(d: InvitationDetails) {
  return {
    title: d.title,
    startAt: d.start,
    endAt: d.end,
    allDay: d.allDay,
    location: d.location ?? null,
    joinUrl: d.joinUrl ?? null,
    organizer: person(d.organizer),
    attendees: d.attendees.map(person),
  };
}

/**
 * Saves the meeting an invitation describes: one row per thread and iCalendar UID, so an
 * update or a cancellation changes it. A new time or a cancellation notifies the user.
 * The invitation's own details replace what the model read from the text.
 */
export async function saveInvitation(
  deps: Pick<SyncDeps, "db" | "redis">,
  target: { userId: string; mailboxId: string; threadId: string },
  invitation: Invitation,
): Promise<Exclude<InvitationRunResult, "skipped" | "none">> {
  const { db } = deps;
  const result = await db.transaction(async (tx) => {
    const matching = await tx
      .select()
      .from(schema.meetings)
      .where(and(eq(schema.meetings.threadId, target.threadId), isNotNull(schema.meetings.icalUid)));
    const uid = invitation.icalUid;
    // A cancellation without a UID (Outlook removed the event) cancels the thread's meeting.
    const existing: MeetingRow | undefined = uid ? matching.find((m) => m.icalUid === uid) : matching.length === 1 ? matching[0] : undefined;

    if (invitation.kind === "cancel") {
      if (existing) {
        if (existing.change === "cancellation") return "canceled-again" as const;
        await tx.update(schema.meetings).set({ change: "cancellation" }).where(eq(schema.meetings.id, existing.id));
        return "canceled" as const;
      }
      if (!uid || !invitation.details) return "canceled-again" as const;
      await tx.insert(schema.meetings).values({
        ...target,
        kind: "meeting",
        change: "cancellation",
        rsvp: "needs_action",
        icalUid: uid,
        source: "ical",
        ...fields(invitation.details),
      });
      return "canceled-again" as const;
    }

    await tx.delete(schema.meetings).where(and(eq(schema.meetings.threadId, target.threadId), eq(schema.meetings.source, "ai")));
    const moved =
      existing !== undefined &&
      existing.change !== "cancellation" &&
      (existing.startAt.getTime() !== invitation.start.getTime() || existing.endAt.getTime() !== invitation.end.getTime());
    const providerEventId = invitation.providerEventId ?? existing?.providerEventId ?? null;
    const values = {
      ...fields(invitation),
      kind: "meeting" as const,
      change: moved ? ("reschedule" as const) : existing && existing.change !== "cancellation" ? existing.change : ("invite" as const),
      previousStartAt: moved ? existing!.startAt : (existing?.previousStartAt ?? null),
      // Gmail's copy of the invitation always says "not answered"; an answer given since is kept.
      rsvp: invitation.rsvp !== "needs_action" ? invitation.rsvp : (existing?.rsvp ?? "needs_action"),
      providerEventId,
      addedToCalendar: providerEventId !== null || (existing?.addedToCalendar ?? false),
    };
    if (existing) {
      await tx.update(schema.meetings).set(values).where(eq(schema.meetings.id, existing.id));
    } else {
      await tx.insert(schema.meetings).values({ ...target, icalUid: invitation.icalUid, source: "ical", ...values });
    }
    return moved ? ("rescheduled" as const) : ("saved" as const);
  });

  if (result === "rescheduled" || result === "canceled") await notify(deps, target.userId, "meeting_change", target.threadId);
  if (deps.redis) await publishEvent(deps.redis, target.userId, { type: "threads.changed", threadIds: [target.threadId], removedIds: [] });
  return result === "canceled-again" ? "canceled" : result;
}

/**
 * Reads one invitation and saves its meeting. Retryable errors are thrown; a message
 * that's gone, or calendar access that isn't granted, ends the job quietly.
 */
export async function runInvitationJob(deps: SyncDeps, job: InvitationJob): Promise<InvitationRunResult> {
  const loaded = await loadMailbox(deps, job.mailboxId);
  if (loaded.stopped) return "skipped";
  const { mailbox, provider, ctx } = loaded;
  const [thread] = await deps.db
    .select({ id: schema.threads.id })
    .from(schema.threads)
    .where(and(eq(schema.threads.id, job.threadId), eq(schema.threads.mailboxId, mailbox.id)));
  if (!thread) return "skipped";

  let invitation: Invitation | null;
  try {
    invitation = await provider.getInvitation(ctx, job.providerMessageId, mailbox.email);
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.code === "not-found" || error.code === "forbidden" || error.code === "invalid-request") return "skipped";
    if (error.code === "auth-revoked") {
      await markDisconnected(deps.db, mailbox.id);
      return "skipped";
    }
    throw error;
  }
  if (!invitation) return "none";
  return saveInvitation(deps, { userId: mailbox.userId, mailboxId: mailbox.id, threadId: thread.id }, invitation);
}
