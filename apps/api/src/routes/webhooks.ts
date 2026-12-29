import { schema } from "@clearbox/db";
import { graphNotificationMailbox, onGraphLifecycle, type SyncQueue } from "@clearbox/mail";
import { ProviderError } from "@clearbox/providers";
import { and, eq, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { pushSettings } from "../config";
import type { MailProviders } from "../mail/providers";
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

/** What Graph posts: change notifications or lifecycle events, each naming its subscription. */
const GraphBody = z.object({
  value: z
    .array(
      z.object({
        subscriptionId: z.string().min(1).max(200),
        clientState: z.string().max(512).optional(),
        lifecycleEvent: z.string().max(64).optional(),
      }),
    )
    .max(1000),
});
const ValidationQuery = z.object({ validationToken: z.string().min(1).max(4096).optional() });

/**
 * Gmail push through Pub/Sub (on only with GOOGLE_PUBSUB_* set). Each push carries a
 * Google-signed token: its issuer, audience and service account are checked. A push only
 * says "something changed", so it queues the same changes sync the poll does, and returns.
 */
export async function webhookRoutes(
  app: FastifyInstance,
  opts: { syncQueue: SyncQueue; providers: MailProviders; jwks?: JWTVerifyGetKey },
) {
  if (app.deps.config.graphPush) graphWebhooks(app, opts);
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

/**
 * Outlook push through Graph subscriptions (on only with PUBLIC_WEBHOOK_BASE_URL set).
 * Graph proves an endpoint by posting a validationToken that must come straight back as
 * text. After that each notification names its subscription and echoes the clientState,
 * checked against the hash stored for that mailbox; anything else is acknowledged and
 * dropped, so a stranger can make Graph's retries stop but can't make Clearbox read mail.
 */
function graphWebhooks(app: FastifyInstance, opts: { syncQueue: SyncQueue; providers: MailProviders }) {
  const { config, db, redis } = app.deps;
  const push = pushSettings(config);
  const syncDeps = { db, redis, providers: opts.providers, tokenKeys: config.tokenKeys, contentKeys: config.contentKeys };
  const routeOptions = { bodyLimit: 512 * 1024, config: { csrf: false, rateLimit: { max: 600, timeWindow: "1 minute" } } };
  const queueChanges = (mailboxId: string) => opts.syncQueue.enqueue({ mailboxId, kind: "changes", since: "", processed: 0 });

  /** The handshake when a subscription is created; true if this request was one. */
  function validation(request: FastifyRequest, reply: FastifyReply): boolean {
    const { validationToken } = ValidationQuery.parse(request.query);
    if (!validationToken) return false;
    // Plain text, so the echo can't be read as markup.
    reply.status(200).header("content-type", "text/plain; charset=utf-8").send(validationToken);
    return true;
  }

  /** The mailboxes behind the verified entries of a post, each once. */
  async function verified(body: z.infer<typeof GraphBody>) {
    const out = new Map<string, string>();
    for (const n of body.value) {
      const mailboxId = await graphNotificationMailbox(db, n.subscriptionId, n.clientState);
      if (mailboxId) out.set(mailboxId, n.lifecycleEvent ?? "");
    }
    return out;
  }

  app.post("/webhooks/graph", routeOptions, async (request, reply) => {
    if (validation(request, reply)) return reply;
    const parsed = GraphBody.safeParse(request.body);
    if (!parsed.success) return reply.status(202).send();
    const mailboxes = await verified(parsed.data);
    // A notification only says "something changed"; delta says what.
    for (const id of mailboxes.keys()) await queueChanges(id);
    request.log.info({ notifications: parsed.data.value.length, mailboxes: mailboxes.size }, "graph push queued");
    return reply.status(202).send();
  });

  app.post("/webhooks/graph/lifecycle", routeOptions, async (request, reply) => {
    if (validation(request, reply)) return reply;
    const parsed = GraphBody.safeParse(request.body);
    if (!parsed.success) return reply.status(202).send();
    for (const [mailboxId, event] of await verified(parsed.data)) {
      try {
        const outcome = await onGraphLifecycle(syncDeps, mailboxId, event, push);
        if (outcome === "sync") await queueChanges(mailboxId);
        request.log.info({ mailboxId, event, outcome }, "graph lifecycle handled");
      } catch (error) {
        // The daily renewal and the poll cover a subscription this couldn't fix.
        request.log.warn({ mailboxId, event, code: error instanceof ProviderError ? error.code : "unknown" }, "graph lifecycle failed");
      }
    }
    return reply.status(202).send();
  });
}
