import { schema } from "@clearbox/db";
import { cancelScheduledSend, scheduleSend, SendError, sendNow, type SendQueue } from "@clearbox/mail";
import { ProviderError } from "@clearbox/providers";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { MailProviders } from "../mail/providers";
import { HttpError } from "../plugins/errors";
import { requireSession } from "../plugins/session";

/** Send later needs a moment to queue, and a draft waiting over a year is surely a mistake. */
const MIN_DELAY_MS = 60_000;
const MAX_DELAY_MS = 365 * 86_400_000;

const Recipients = z.array(z.email().max(320)).max(50);
const SendBody = z
  .object({
    accountId: z.uuid(),
    threadId: z.uuid().optional(),
    to: Recipients.min(1),
    cc: Recipients.default([]),
    subject: z.string().max(998),
    bodyText: z.string().max(100_000),
    scheduledFor: z.iso.datetime({ offset: true }).optional(),
    remindAfterDays: z.number().int().min(1).max(60).optional(),
  })
  .strict();
const IdParams = z.object({ id: z.uuid() });

/** Errors whose message is safe to show; none repeats anything the user wrote. */
function sendFailure(error: unknown): never {
  if (error instanceof SendError) {
    if (error.code === "reconnect_required") {
      throw new HttpError(409, "reconnect_required", "Reconnect this mailbox to send from it.");
    }
    throw new HttpError(404, "not_found", "That mailbox or conversation isn't here any more.");
  }
  if (error instanceof ProviderError) {
    if (error.code === "rate-limited") throw new HttpError(429, "provider_busy", "Gmail is busy. Try again in a minute.");
    if (error.code === "invalid-request") throw new HttpError(400, "rejected", "Gmail didn't accept this message. Check the addresses.");
    throw new HttpError(502, "provider_unavailable", "Couldn't reach Gmail, so nothing was sent. Try again.");
  }
  throw error;
}

export async function messageRoutes(app: FastifyInstance, opts: { providers: MailProviders; sendQueue: SendQueue }) {
  const { config, db, redis } = app.deps;
  const syncDeps = { db, redis, providers: opts.providers, tokenKeys: config.tokenKeys, contentKeys: config.contentKeys };
  const limits = { rateLimit: { max: 30, timeWindow: "1 minute" } };

  /** Sends now, or with `scheduledFor` saves a draft at the provider and sends it then. */
  app.post("/messages", { config: limits, preHandler: requireSession }, async (request, reply) => {
    const body = SendBody.parse(request.body);
    const userId = request.session!.userId;
    const input = {
      mailboxId: body.accountId,
      threadId: body.threadId,
      to: body.to,
      cc: body.cc,
      subject: body.subject,
      bodyText: body.bodyText,
      remindAfterDays: body.remindAfterDays,
    };

    if (!body.scheduledFor) {
      try {
        return await sendNow(syncDeps, userId, input);
      } catch (error) {
        request.log.warn({ code: error instanceof ProviderError || error instanceof SendError ? error.code : "unknown" }, "send failed");
        return sendFailure(error);
      }
    }

    const sendAt = new Date(body.scheduledFor);
    const delay = sendAt.getTime() - Date.now();
    if (delay < MIN_DELAY_MS || delay > MAX_DELAY_MS) {
      throw new HttpError(400, "invalid_time", "Pick a time at least a minute from now and within a year.");
    }
    let scheduled;
    try {
      scheduled = await scheduleSend(syncDeps, userId, { ...input, sendAt });
    } catch (error) {
      request.log.warn({ code: error instanceof ProviderError || error instanceof SendError ? error.code : "unknown" }, "schedule failed");
      return sendFailure(error);
    }
    // If queuing fails, the worker's overdue check still sends it, a minute late.
    await opts.sendQueue.schedule({ scheduledSendId: scheduled.id }, scheduled.sendAt, config.sendLaterMaxAttempts);
    return reply.status(201).send({ id: scheduled.id, scheduledFor: scheduled.sendAt.toISOString() });
  });

  /** Sends waiting for their time. The message itself is in the user's Drafts folder at the provider. */
  app.get("/messages/scheduled", { preHandler: requireSession }, async (request) => {
    const rows = await db
      .select({
        id: schema.scheduledSends.id,
        accountId: schema.scheduledSends.mailboxId,
        threadId: schema.scheduledSends.threadId,
        sendAt: schema.scheduledSends.sendAt,
        state: schema.scheduledSends.state,
      })
      .from(schema.scheduledSends)
      .where(and(eq(schema.scheduledSends.userId, request.session!.userId), inArray(schema.scheduledSends.state, ["scheduled", "sending"])))
      .orderBy(asc(schema.scheduledSends.sendAt));
    return rows.map((r) => ({ ...r, sendAt: r.sendAt.toISOString() }));
  });

  /** Cancels the send; the draft stays in Drafts, so nothing written is lost. */
  app.delete("/messages/scheduled/:id", { preHandler: requireSession }, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const userId = request.session!.userId;
    if (await cancelScheduledSend({ db }, userId, id)) return reply.status(204).send();
    const [row] = await db
      .select({ state: schema.scheduledSends.state })
      .from(schema.scheduledSends)
      .where(and(eq(schema.scheduledSends.id, id), eq(schema.scheduledSends.userId, userId)));
    if (!row) throw new HttpError(404, "not_found", "That scheduled message isn't here any more.");
    throw new HttpError(409, "too_late", row.state === "canceled" ? "It's already canceled." : "It's already been sent or is sending now.");
  });
}
