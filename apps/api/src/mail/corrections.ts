import { schema, type Database } from "@clearbox/db";
import { ACTION_STATUSES, EMAIL_TYPES } from "@clearbox/shared";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

const TypeValue = z.enum(EMAIL_TYPES).nullable();
const Side = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status"), value: z.enum(ACTION_STATUSES) }),
  z.object({ kind: z.literal("type"), value: TypeValue }),
]);

/** The web app's CategoryCorrection: what the AI chose and what the user says it is. */
export const CorrectionSchema = z
  .object({ from: Side, to: Side })
  .strict()
  .refine((c) => c.from.kind === c.to.kind, { message: "from and to must be the same kind" });
export type CorrectionBody = z.infer<typeof CorrectionSchema>;

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/**
 * Stores one correction for the classifier (§9, decision 4): the sender's domain, the old
 * and new category, and the message it was about. It's read back only into this user's
 * prompts, never another's. Subject and preview stay on the message, not here.
 */
export async function recordCorrection(db: Database, userId: string, threadId: string, correction: CorrectionBody): Promise<boolean> {
  const [thread] = await db
    .select({ id: schema.threads.id, mailboxId: schema.threads.mailboxId })
    .from(schema.threads)
    .where(and(eq(schema.threads.id, threadId), eq(schema.threads.userId, userId)));
  if (!thread) return false;

  const messages = await db
    .select({ id: schema.messages.id, fromEmail: schema.messages.fromEmail, isFromMe: schema.messages.isFromMe })
    .from(schema.messages)
    .where(eq(schema.messages.threadId, threadId))
    .orderBy(desc(schema.messages.sentAt));
  // The example is about who wrote to the user, so the latest message from someone else.
  const subject = messages.find((m) => !m.isFromMe) ?? messages[0];
  if (!subject) return false;

  await db.insert(schema.aiFeedback).values({
    userId,
    mailboxId: thread.mailboxId,
    messageId: subject.id,
    senderDomain: domainOf(subject.fromEmail),
    field: correction.to.kind,
    fromValue: correction.from.value,
    toValue: correction.to.value,
  });
  return true;
}
