import { schema, type Database } from "@clearbox/db";
import { openReason, sealReason } from "@clearbox/db/sealed";
import type { ProviderMessageMeta } from "@clearbox/providers";
import type { ActionStatus, EmailType, PriorityLevel } from "@clearbox/shared";
import { encryptField, fieldAad, type KeyRing } from "@clearbox/shared/crypto";
import { and, eq, notInArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { classifyThread, isFromMe, type AiVerdict, type UserState } from "./classify";
import { resolveIfAnswered } from "./follow-ups";

export interface SaveContext {
  db: Database;
  contentKeys: KeyRing;
  mailbox: { id: string; userId: string; email: string };
  followUpDays: number;
  now: Date;
  /** Called after the save commits for a thread whose new last message signals couldn't sort. */
  needsAi?: (threadId: string) => void;
  /** Called after the save commits with new, recent messages from others that carry an invitation. */
  invitations?: (threadId: string, providerMessageIds: string[]) => void;
}

/** Invitations older than this aren't read (meetings.ts, INVITATION_MAX_AGE_DAYS). */
const INVITATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const PREVIEW_MAX = 200;

/** Encrypts a row's subject and preview with that row's id in the AAD. Both share one key version. */
function sealContent(keys: KeyRing, table: "threads" | "messages", rowId: string, subject: string, preview: string) {
  const s = encryptField(keys, subject, fieldAad(table, rowId, "subject_enc"));
  const p = encryptField(keys, preview.slice(0, PREVIEW_MAX), fieldAad(table, rowId, "preview_enc"));
  return { subjectEnc: s.value, previewEnc: p.value, contentKeyVersion: s.keyVersion };
}

/** Everyone on the thread except the mailbox owner, once each. */
function participantsOf(messages: ProviderMessageMeta[], me: string) {
  const seen = new Map<string, { name: string; email: string }>();
  for (const m of messages) {
    for (const a of [m.from, ...m.to, ...m.cc]) {
      const email = a.email.toLowerCase();
      if (email === me.toLowerCase()) continue;
      const known = seen.get(email);
      if (!known || (known.name === email && a.name)) seen.set(email, { name: a.name ?? email, email });
    }
  }
  return [...seen.values()];
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

type ClassificationRow = typeof schema.classifications.$inferSelect;

async function classificationOf(tx: Tx, thread: typeof schema.threads.$inferSelect | undefined) {
  if (!thread) return undefined;
  const [c] = await tx.select().from(schema.classifications).where(eq(schema.classifications.threadId, thread.id));
  return c;
}

function userStateOf(thread: typeof schema.threads.$inferSelect | undefined, c: ClassificationRow | undefined): UserState {
  if (!thread) return { doneAt: null, snoozedUntil: null, statusOverride: null, lockedType: null, lockedPriority: null };
  return {
    doneAt: thread.doneAt,
    snoozedUntil: thread.snoozedUntil,
    statusOverride:
      c?.statusOverride && c.statusOverrideAt ? { status: c.statusOverride as ActionStatus, setAt: c.statusOverrideAt } : null,
    lockedType: c?.userLockedType ? { type: (c.type as EmailType | null) ?? null } : null,
    lockedPriority: c?.userLockedPriority ? { level: c.priorityLevel as PriorityLevel } : null,
  };
}

/**
 * Writes one provider thread: the thread row, its messages and its classification.
 * Subjects and previews are encrypted; what the user set (done, snooze, manual status,
 * corrected type or priority) is kept. An empty message list means the thread is gone.
 * Returns the thread's id, or null when it was deleted.
 */
export async function saveThread(
  ctx: SaveContext,
  providerThreadId: string,
  messages: ProviderMessageMeta[],
): Promise<string | null> {
  const { db, contentKeys, mailbox, now } = ctx;
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(schema.threads)
      .where(and(eq(schema.threads.mailboxId, mailbox.id), eq(schema.threads.providerThreadId, providerThreadId)));

    if (messages.length === 0) {
      if (existing) await tx.delete(schema.threads).where(eq(schema.threads.id, existing.id));
      return null;
    }
    // Moved back to the inbox at the provider: that reopens a thread marked done here.
    const reopened = existing !== undefined && !existing.inInbox && messages.some((m) => m.inInbox);

    const sorted = [...messages].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    const last = sorted[sorted.length - 1]!;
    const threadId = existing?.id ?? uuidv7();
    const subject = last.subject || [...sorted].reverse().find((m) => m.subject)?.subject || "(no subject)";

    const threadValues = {
      ...sealContent(contentKeys, "threads", threadId, subject, last.snippet),
      participants: participantsOf(sorted, mailbox.email),
      lastMessageAt: last.sentAt,
      lastMessageFromMe: isFromMe(last, mailbox.email),
      messageCount: sorted.length,
      unread: sorted.some((m) => !m.isRead),
      starred: sorted.some((m) => m.isStarred),
      hasAttachments: sorted.some((m) => m.attachments.length > 0),
      inInbox: sorted.some((m) => m.inInbox),
      providerSpam: sorted.some((m) => m.isSpam),
      ...(reopened ? { doneAt: null } : {}),
      updatedAt: now,
    };
    if (existing) {
      await tx.update(schema.threads).set(threadValues).where(eq(schema.threads.id, threadId));
    } else {
      await tx.insert(schema.threads).values({ id: threadId, userId: mailbox.userId, mailboxId: mailbox.id, providerThreadId, ...threadValues });
    }

    const known = new Map(
      (
        await tx
          .select({ id: schema.messages.id, providerMessageId: schema.messages.providerMessageId })
          .from(schema.messages)
          .where(eq(schema.messages.threadId, threadId))
      ).map((m) => [m.providerMessageId, m.id]),
    );
    let lastMessageRowId = "";
    const newInvitations: string[] = [];
    for (const m of sorted) {
      const id = known.get(m.providerMessageId) ?? uuidv7();
      if (
        !known.has(m.providerMessageId) &&
        m.hasCalendarPart &&
        !isFromMe(m, mailbox.email) &&
        m.sentAt.getTime() > now.getTime() - INVITATION_WINDOW_MS
      ) {
        newInvitations.push(m.providerMessageId);
      }
      lastMessageRowId = id;
      const values = {
        ...sealContent(contentKeys, "messages", id, m.subject, m.snippet),
        internetMessageId: m.internetMessageId ?? null,
        fromName: m.from.name ?? null,
        fromEmail: m.from.email,
        toRecipients: m.to.map((a) => ({ name: a.name ?? a.email, email: a.email })),
        ccRecipients: m.cc.map((a) => ({ name: a.name ?? a.email, email: a.email })),
        sentAt: m.sentAt,
        isFromMe: isFromMe(m, mailbox.email),
        attachments: m.attachments,
        listUnsubscribe: m.listUnsubscribe ? JSON.stringify(m.listUnsubscribe) : null,
        hasCalendarPart: m.hasCalendarPart,
        providerLabels: m.labels,
      };
      if (known.has(m.providerMessageId)) {
        await tx.update(schema.messages).set(values).where(eq(schema.messages.id, id));
      } else {
        await tx.insert(schema.messages).values({ id, userId: mailbox.userId, threadId, providerMessageId: m.providerMessageId, ...values });
      }
    }
    // Messages deleted at the provider go here too.
    await tx
      .delete(schema.messages)
      .where(
        and(
          eq(schema.messages.threadId, threadId),
          notInArray(
            schema.messages.providerMessageId,
            sorted.map((m) => m.providerMessageId),
          ),
        ),
      );

    // A reply from someone else ends the wait a follow-up was set for.
    const lastReply = [...sorted].reverse().find((m) => !isFromMe(m, mailbox.email));
    const followUp = existing ? await resolveIfAnswered(tx, threadId, lastReply?.sentAt ?? null, now) : undefined;

    const previous = await classificationOf(tx, existing);
    const user = userStateOf(existing, previous);
    const clearDoneOverride = reopened && user.statusOverride?.status === "done";
    // An AI pass on this same last message still holds; a new message needs a new one.
    const kept = previous?.model && previous.classifiedMessageId === lastMessageRowId ? previous : undefined;
    const c = classifyThread({
      messages: sorted,
      mailboxEmail: mailbox.email,
      followUpDays: ctx.followUpDays,
      followUpDueAt: followUp?.dueAt ?? null,
      now,
      user: reopened ? { ...user, doneAt: null, statusOverride: clearDoneOverride ? null : user.statusOverride } : user,
      ai: kept && verdictOf(ctx.contentKeys, kept),
    });
    const classification = {
      status: c.status,
      type: c.type,
      unsure: c.unsure,
      responseExpectation: c.responseExpectation,
      priorityLevel: c.priorityLevel,
      priorityScore: c.priorityScore,
      priorityReasons: c.priorityReasons,
      confidence: c.confidence,
      ...sealReason(ctx.contentKeys, threadId, c.reason),
      source: c.source,
      model: kept?.model ?? null,
      classifiedMessageId: lastMessageRowId,
      nextCheckAt: c.nextCheckAt,
      ...(clearDoneOverride ? { statusOverride: null, statusOverrideAt: null } : {}),
      updatedAt: now,
    };
    await tx
      .insert(schema.classifications)
      .values({ threadId, userId: mailbox.userId, ...classification })
      .onConflictDoUpdate({ target: schema.classifications.threadId, set: classification });

    return { threadId, needsAi: !kept && !c.signalDecided, newInvitations };
  }).then((saved) => {
    if (!saved) return null;
    if (saved.needsAi) ctx.needsAi?.(saved.threadId);
    if (saved.newInvitations.length) ctx.invitations?.(saved.threadId, saved.newInvitations);
    return saved.threadId;
  });
}

/** The AI's part of a stored classification, to carry over while the last message is unchanged. */
export function verdictOf(keys: KeyRing, c: ClassificationRow): AiVerdict {
  return {
    type: (c.type as EmailType | null) ?? null,
    responseExpectation: c.responseExpectation,
    priority: { level: c.priorityLevel as PriorityLevel, score: c.priorityScore, reasons: c.priorityReasons },
    confidence: c.confidence,
    reason: openReason(keys, c),
    unsure: c.unsure,
  };
}
