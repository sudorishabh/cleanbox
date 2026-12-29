import { schema } from "@clearbox/db";
import { exportState, forgetUser, startExport, takeExport, type ExportQueue } from "@clearbox/mail";
import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditUserRef } from "../auth/users";
import type { MailProviders } from "../mail/providers";
import { revokeMailbox } from "../mail/revoke";
import { HttpError } from "../plugins/errors";
import { clearSessionCookie, requireSession } from "../plugins/session";

/** The web app asks the user to confirm; the API wants that said explicitly. */
const DeleteBody = z.object({ confirm: z.literal(true) }).strict();
const ExportParams = z.object({ id: z.uuid() });

const GONE = "This export has expired or was already downloaded. Start a new one.";

/** Exporting and deleting the account (design §3 and §7). */
export async function accountRoutes(app: FastifyInstance, opts: { providers: MailProviders; exportQueue: ExportQueue }) {
  const { config, db, redis } = app.deps;
  const limits = { rateLimit: { max: 5, timeWindow: "1 minute" } };

  /** Starts building an export in the worker. It can be downloaded once, within an hour. */
  app.post("/me/export", { config: { rateLimit: { max: 3, timeWindow: "10 minutes" } }, preHandler: requireSession }, async (request, reply) => {
    const job = { userId: request.session!.userId, exportId: uuidv7() };
    await startExport(redis, job);
    await opts.exportQueue.enqueue(job);
    await db.insert(schema.auditLog).values({ userRef: auditUserRef(config.auditHmacKey, job.userId), action: "data.export", requestId: request.id });
    return reply.status(202).send({ id: job.exportId, state: "pending" });
  });

  app.get("/me/export/:id", { preHandler: requireSession }, async (request) => {
    const { id } = ExportParams.parse(request.params);
    const state = await exportState(redis, request.session!.userId, id);
    if (!state) throw new HttpError(404, "export_gone", GONE);
    return { id, state };
  });

  /** The file itself; downloading it deletes it. */
  app.get("/me/export/:id/file", { preHandler: requireSession }, async (request, reply) => {
    const { id } = ExportParams.parse(request.params);
    const userId = request.session!.userId;
    const state = await exportState(redis, userId, id);
    if (!state) throw new HttpError(404, "export_gone", GONE);
    if (state !== "ready") throw new HttpError(409, "export_not_ready", "This export isn't ready yet.");
    const text = await takeExport({ redis, contentKeys: config.contentKeys }, userId, id);
    if (text === null) throw new HttpError(404, "export_gone", GONE);
    const day = new Date().toISOString().slice(0, 10);
    return reply
      .header("content-type", "application/json; charset=utf-8")
      .header("content-disposition", `attachment; filename="clearbox-export-${day}.json"`)
      .header("cache-control", "no-store")
      .send(text);
  });

  /**
   * Revokes every mailbox at its provider, deletes the user and everything of theirs (by
   * cascade: mailboxes, mail, AI results, sessions and the rest), and clears their cached
   * keys. The audit log keeps one entry with an HMAC of the user id, nothing more.
   */
  app.delete("/me", { config: limits, preHandler: requireSession }, async (request, reply) => {
    DeleteBody.parse(request.body);
    const userId = request.session!.userId;
    const mailboxes = await db.select().from(schema.mailboxes).where(eq(schema.mailboxes.userId, userId));
    for (const mailbox of mailboxes) {
      await revokeMailbox({ db, tokenKeys: config.tokenKeys, config, providers: opts.providers, log: request.log }, mailbox);
    }
    const threads = await db.select({ id: schema.threads.id }).from(schema.threads).where(eq(schema.threads.userId, userId));
    const messages = await db.select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.userId, userId));

    await db.transaction(async (tx) => {
      await tx.delete(schema.users).where(eq(schema.users.id, userId));
      await tx.insert(schema.auditLog).values({ userRef: auditUserRef(config.auditHmacKey, userId), action: "user.delete", requestId: request.id });
    });
    const forgotten = await forgetUser(redis, {
      userId,
      mailboxIds: mailboxes.map((m) => m.id),
      threadIds: threads.map((t) => t.id),
      messageIds: messages.map((m) => m.id),
    });
    request.log.info({ mailboxes: mailboxes.length, threads: threads.length, cacheKeys: forgotten }, "account deleted");
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });
}
