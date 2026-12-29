import { schema } from "@clearbox/db";
import { openMeeting, sealMeeting } from "@clearbox/db/sealed";
import { ProviderError, type Invitation, type InvitationDetails, type InvitationRsvp } from "@clearbox/providers";
import type { Meeting } from "@clearbox/shared";
import type { KeyRing } from "@clearbox/shared/crypto";
import { and, asc, eq, gt, isNotNull, lt } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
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

/** The row's columns for an invitation's details; its text is sealed with the row id. */
function fields(keys: KeyRing, rowId: string, d: InvitationDetails) {
  return {
    ...sealMeeting(keys, rowId, { title: d.title, location: d.location ?? null, joinUrl: d.joinUrl ?? null }),
    startAt: d.start,
    endAt: d.end,
    allDay: d.allDay,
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
  deps: Pick<SyncDeps, "db" | "redis" | "contentKeys">,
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
      const id = uuidv7();
      await tx.insert(schema.meetings).values({
        id,
        ...target,
        kind: "meeting",
        change: "cancellation",
        rsvp: "needs_action",
        icalUid: uid,
        source: "ical",
        ...fields(deps.contentKeys, id, invitation.details),
      });
      return "canceled-again" as const;
    }

    await tx.delete(schema.meetings).where(and(eq(schema.meetings.threadId, target.threadId), eq(schema.meetings.source, "ai")));
    const moved =
      existing !== undefined &&
      existing.change !== "cancellation" &&
      (existing.startAt.getTime() !== invitation.start.getTime() || existing.endAt.getTime() !== invitation.end.getTime());
    const providerEventId = invitation.providerEventId ?? existing?.providerEventId ?? null;
    const id = existing?.id ?? uuidv7();
    const values = {
      ...fields(deps.contentKeys, id, invitation),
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
      await tx.insert(schema.meetings).values({ id, ...target, icalUid: invitation.icalUid, source: "ical", ...values });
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

/** The web app's shape of a meeting. */
export function toMeeting(keys: KeyRing, row: MeetingRow): Meeting {
  const { title, location, joinUrl } = openMeeting(keys, row);
  return {
    id: row.id,
    threadId: row.threadId,
    accountId: row.mailboxId,
    kind: row.kind,
    change: row.change,
    title,
    start: row.startAt.toISOString(),
    end: row.endAt.toISOString(),
    allDay: row.allDay,
    ...(location ? { location } : {}),
    ...(joinUrl ? { joinUrl } : {}),
    organizer: row.organizer,
    attendees: row.attendees,
    rsvp: row.rsvp as InvitationRsvp,
    addedToCalendar: row.addedToCalendar,
    invitation: row.source === "ical",
    ...(row.previousStartAt ? { previousStart: row.previousStartAt.toISOString() } : {}),
  };
}

/** The meetings list is short; this caps a range left open. */
export const MEETINGS_LIMIT = 500;

/** The user's meetings that end after `from` and start before `to`, earliest first. */
export async function listMeetings(
  deps: Pick<SyncDeps, "db" | "contentKeys">,
  userId: string,
  range: { from?: Date; to?: Date } = {},
): Promise<Meeting[]> {
  const { db } = deps;
  const rows = await db
    .select()
    .from(schema.meetings)
    .where(
      and(
        eq(schema.meetings.userId, userId),
        range.from ? gt(schema.meetings.endAt, range.from) : undefined,
        range.to ? lt(schema.meetings.startAt, range.to) : undefined,
      ),
    )
    .orderBy(asc(schema.meetings.startAt))
    .limit(MEETINGS_LIMIT);
  return rows.map((row) => toMeeting(deps.contentKeys, row));
}

/** Why a calendar action didn't happen. Messages are for people; none holds content. */
export class MeetingError extends Error {
  constructor(
    readonly code: "not_found" | "no_invitation" | "canceled" | "reconnect_required",
    message: string,
  ) {
    super(message);
    this.name = "MeetingError";
  }
}

/** Loads the user's meeting with its mailbox's provider. */
async function meetingWithProvider(deps: SyncDeps, userId: string, meetingId: string) {
  const [row] = await deps.db
    .select()
    .from(schema.meetings)
    .where(and(eq(schema.meetings.id, meetingId), eq(schema.meetings.userId, userId)));
  if (!row) throw new MeetingError("not_found", "That meeting isn't here any more.");
  const loaded = await loadMailbox(deps, row.mailboxId);
  if (loaded.stopped === "missing") throw new MeetingError("not_found", "That meeting isn't here any more.");
  if (loaded.stopped) throw new MeetingError("reconnect_required", "Reconnect this mailbox to use its calendar.");
  return { row, ...loaded };
}

/** A revoked grant disconnects the mailbox; every provider error is then thrown on. */
async function providerFailed(deps: SyncDeps, mailboxId: string, error: unknown): Promise<never> {
  if (error instanceof ProviderError && error.code === "auth-revoked") {
    await markDisconnected(deps.db, mailboxId);
    throw new MeetingError("reconnect_required", "Reconnect this mailbox to use its calendar.");
  }
  throw error;
}

async function changed(deps: SyncDeps, row: MeetingRow) {
  if (deps.redis) await publishEvent(deps.redis, row.userId, { type: "threads.changed", threadIds: [row.threadId], removedIds: [] });
}

/**
 * Answers an invitation at the provider, which tells the organizer, then keeps the answer.
 * Only a meeting read from a real invitation can be answered.
 */
export async function rsvpMeeting(
  deps: SyncDeps,
  userId: string,
  meetingId: string,
  value: Exclude<InvitationRsvp, "needs_action">,
): Promise<Meeting> {
  const { row, mailbox, provider, ctx } = await meetingWithProvider(deps, userId, meetingId);
  if (row.source !== "ical" || !row.icalUid) {
    throw new MeetingError("no_invitation", "This meeting came from the text of an email, so there's no invitation to answer.");
  }
  if (row.change === "cancellation") throw new MeetingError("canceled", "This meeting was canceled.");
  try {
    await provider.rsvp(ctx, { icalUid: row.icalUid, providerEventId: row.providerEventId ?? undefined, owner: mailbox.email }, value);
  } catch (error) {
    await providerFailed(deps, mailbox.id, error);
  }
  const [saved] = await deps.db.update(schema.meetings).set({ rsvp: value }).where(eq(schema.meetings.id, row.id)).returning();
  await changed(deps, saved!);
  return toMeeting(deps.contentKeys, saved!);
}

/**
 * Puts the meeting on the mailbox's own calendar. An invitation already there is reused
 * rather than copied; nobody is invited or told.
 */
export async function addMeetingToCalendar(deps: SyncDeps, userId: string, meetingId: string): Promise<Meeting> {
  const { row, mailbox, provider, ctx } = await meetingWithProvider(deps, userId, meetingId);
  if (row.addedToCalendar) return toMeeting(deps.contentKeys, row);
  if (row.change === "cancellation") throw new MeetingError("canceled", "This meeting was canceled.");
  const text = openMeeting(deps.contentKeys, row);
  let providerEventId: string;
  try {
    ({ providerEventId } = await provider.addEvent(ctx, {
      title: text.title,
      start: row.startAt,
      end: row.endAt,
      allDay: row.allDay,
      ...(text.location ? { location: text.location } : {}),
      ...(row.icalUid ? { icalUid: row.icalUid } : {}),
    }));
  } catch (error) {
    return providerFailed(deps, mailbox.id, error);
  }
  const [saved] = await deps.db
    .update(schema.meetings)
    .set({ providerEventId, addedToCalendar: true })
    .where(eq(schema.meetings.id, row.id))
    .returning();
  await changed(deps, saved!);
  return toMeeting(deps.contentKeys, saved!);
}
