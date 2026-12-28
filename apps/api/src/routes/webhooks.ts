import { schema } from "@clearbox/db";
import type { SyncQueue } from "@clearbox/mail";
import { and, eq, ne } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { HttpError } from "../plugins/errors";

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
/** Pub/Sub may deliver a message more than once; one delivery per id is enough. */
const SEEN_TTL_SECONDS = 600;

const PushBody = z.object({
  message: z.object({ data: z.string().max(4096), messageId: z.string().max(200) }),
  subscription: z.string().max(500).optional(),
});
/** What Gmail publishes: the mailbox and its newest history id. */
const GmailNotice = z.object({ emailAddress: z.email(), historyId: z.union([z.string(), z.number()]) });

/**
 * Gmail push through Pub/Sub (on only with GOOGLE_PUBSUB_* set). Each push carries a
 * Google-signed token: its issuer, audience and service account are checked. A push only
 * says "something changed", so it queues the same changes sync the poll does, and returns.
 */
export async function webhookRoutes(app: FastifyInstance, opts: { syncQueue: SyncQueue; jwks?: JWTVerifyGetKey }) {
  const { config, db, redis } = app.deps;
  const push = config.gmailPush;
  if (!push) return;
  const jwks = opts.jwks ?? createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

  app.post("/webhooks/gmail", { bodyLimit: 64 * 1024, config: { csrf: false } }, async (request, reply) => {
    const auth = request.headers.authorization;
    const token = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : "";
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: GOOGLE_ISSUERS,
        audience: push.audience,
        algorithms: ["RS256"],
        clockTolerance: 60,
      });
      if (payload.email !== push.serviceAccount || payload.email_verified !== true) throw new Error("wrong sender");
    } catch {
      throw new HttpError(401, "unauthorized", "Not a verified push.");
    }

    const body = PushBody.parse(request.body);
    const fresh = await redis.set(`cb:pubsub:${body.message.messageId}`, "1", "EX", SEEN_TTL_SECONDS, "NX");
    if (!fresh) return reply.status(204).send();

    let notice;
    try {
      notice = GmailNotice.parse(JSON.parse(Buffer.from(body.message.data, "base64").toString("utf8")));
    } catch {
      // Acknowledged anyway: a message Pub/Sub keeps retrying won't read any better.
      request.log.warn("unreadable gmail push");
      return reply.status(204).send();
    }
    const mailboxes = await db
      .select({ id: schema.mailboxes.id })
      .from(schema.mailboxes)
      .where(
        and(
          eq(schema.mailboxes.provider, "gmail"),
          eq(schema.mailboxes.email, notice.emailAddress),
          ne(schema.mailboxes.syncState, "disconnected"),
        ),
      );
    for (const { id } of mailboxes) await opts.syncQueue.enqueue({ mailboxId: id, kind: "changes", since: "", processed: 0 });
    request.log.info({ mailboxes: mailboxes.length }, "gmail push queued");
    return reply.status(204).send();
  });
}
