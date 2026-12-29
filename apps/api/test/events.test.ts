import { schema } from "@clearbox/db";
import { publishEvent, tokenColumns, type SyncJob, type SyncQueue } from "@clearbox/mail";
import type { MailProvider, WatchTarget } from "@clearbox/providers";
import { sha256 } from "@clearbox/shared/crypto";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/sessions";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";

/** Reads a stream until `done` says the text so far is enough. */
async function readUntil(body: ReadableStream<Uint8Array>, done: (text: string) => boolean) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!done(text)) {
    const { value, done: ended } = await reader.read();
    if (ended) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
}

describe.skipIf(!hasServices)("live events (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let base: string;
  let userId: string;
  let cookie: string;

  beforeAll(async () => {
    t = await createTestApp();
    base = await t.app.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    const [user] = await t.db.insert(schema.users).values({ email: "alex@acme.com", emailVerified: true }).returning();
    userId = user!.id;
    cookie = `cb_session=${(await createSession(t.db, t.config.sessionSecrets, userId)).cookieValue}`;
  });

  const open = (headers: Record<string, string> = {}) =>
    fetch(`${base}/v1/events`, { headers: { cookie, origin: ORIGIN, ...headers } });

  it("streams the user's events as they happen, with ids to resume from", async () => {
    const res = await open();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);

    // Another user's events don't arrive.
    await publishEvent(t.redis, uuidv7(), { type: "mailbox.updated", mailboxId: "theirs" });
    await publishEvent(t.redis, userId, { type: "threads.changed", threadIds: ["a"], removedIds: [] });
    const text = await readUntil(res.body!, (s) => s.includes("event: threads.changed"));
    expect(text).toMatch(/^retry: 3000\n\nid: \d+-\d+\nevent: threads\.changed\ndata: \{"type":"threads\.changed","threadIds":\["a"\],"removedIds":\[\]\}\n\n$/);
    expect(text).not.toContain("theirs");
  });

  it("replays what a reconnecting browser missed after Last-Event-ID", async () => {
    await publishEvent(t.redis, userId, { type: "mailbox.updated", mailboxId: "m1" });
    const [first] = await t.redis.xrange(`cb:events:${userId}`, "-", "+");
    const firstId = first![0];
    await publishEvent(t.redis, userId, { type: "notification.created", notificationId: "n1" });

    const res = await open({ "last-event-id": firstId });
    const text = await readUntil(res.body!, (s) => s.includes("notification.created"));
    expect(text).not.toContain("mailbox.updated");
    expect(text).toContain('"notificationId":"n1"');
  });

  it("needs a session", async () => {
    expect((await fetch(`${base}/v1/events`)).status).toBe(401);
  });
});

describe.skipIf(!hasServices)("gmail push webhook (integration)", () => {
  const AUDIENCE = "https://api.example.com/v1/webhooks/gmail";
  const SERVICE_ACCOUNT = "push@p.iam.gserviceaccount.com";
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const jobs: SyncJob[] = [];
  const syncQueue: SyncQueue = { enqueue: async (j) => void jobs.push(j), close: async () => {} };
  let mailboxId: string;
  let sign: (claims: Record<string, unknown>) => Promise<string>;

  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
    sign = (claims) =>
      new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuedAt().setExpirationTime("5m").sign(privateKey);
    t = await createTestApp(
      {
        GOOGLE_PUBSUB_TOPIC: "projects/p/topics/gmail",
        GOOGLE_PUBSUB_PUSH_AUDIENCE: AUDIENCE,
        GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT: SERVICE_ACCOUNT,
      },
      undefined,
      { syncQueue, pushJwks: createLocalJWKSet({ keys: [jwk] }) },
    );
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    jobs.length = 0;
    const [user] = await t.db.insert(schema.users).values({ email: "alex@acme.com", emailVerified: true }).returning();
    mailboxId = uuidv7();
    await t.db.insert(schema.mailboxes).values({
      id: mailboxId,
      userId: user!.id,
      provider: "gmail",
      providerAccountId: "g-1",
      email: "alex@acme.com",
      displayName: "Acme",
      color: "blue",
      syncState: "synced",
      ...tokenColumns(t.config.tokenKeys, mailboxId, { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }),
    });
  });

  const good = { iss: "https://accounts.google.com", aud: AUDIENCE, email: SERVICE_ACCOUNT, email_verified: true };
  const body = (messageId = "msg-1", emailAddress = "Alex@acme.com") => ({
    message: { data: Buffer.from(JSON.stringify({ emailAddress, historyId: 4321 })).toString("base64"), messageId },
    subscription: "projects/p/subscriptions/gmail-push",
  });
  const deliver = async (claims: Record<string, unknown>, payload: object = body()) =>
    t.app.inject({ method: "POST", url: "/v1/webhooks/gmail", payload, headers: { authorization: `Bearer ${await sign(claims)}` } });

  it("queues a changes sync for the mailbox once per message", async () => {
    expect((await deliver(good)).statusCode).toBe(204);
    expect(jobs).toEqual([{ mailboxId, kind: "changes", since: "", processed: 0 }]);
    // Pub/Sub redelivers: the second copy is acknowledged and ignored.
    expect((await deliver(good)).statusCode).toBe(204);
    expect(jobs).toHaveLength(1);
    // An address Clearbox doesn't know is acknowledged too, so Pub/Sub stops retrying.
    expect((await deliver(good, body("msg-2", "someone@else.com"))).statusCode).toBe(204);
    expect(jobs).toHaveLength(1);
  });

  it("refuses pushes not signed for this audience by the push service account", async () => {
    for (const claims of [{ ...good, aud: "https://evil.example" }, { ...good, email: "other@p.iam.gserviceaccount.com" }, { ...good, iss: "https://evil.example" }]) {
      expect((await deliver(claims)).statusCode).toBe(401);
    }
    const unsigned = await t.app.inject({ method: "POST", url: "/v1/webhooks/gmail", payload: body() });
    expect(unsigned.statusCode).toBe(401);
    expect(jobs).toEqual([]);
  });
});

describe.skipIf(!hasServices)("graph push webhooks (integration)", () => {
  const SECRET = "client-state-secret-0123456789abcdef";
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const jobs: SyncJob[] = [];
  const watches: { target: WatchTarget; current?: string }[] = [];
  const syncQueue: SyncQueue = { enqueue: async (j) => void jobs.push(j), close: async () => {} };
  const outlook = {
    provider: "outlook",
    async watch(_ctx: unknown, target: WatchTarget, current?: { watchId?: string }) {
      watches.push({ target, current: current?.watchId });
      return { watchId: current?.watchId ?? "sub-new", expiresAt: new Date(Date.now() + 6 * 86_400_000), renewed: Boolean(current?.watchId) };
    },
  } as unknown as MailProvider;
  let mailboxId: string;

  beforeAll(async () => {
    t = await createTestApp({ PUBLIC_WEBHOOK_BASE_URL: "https://api.example.com" }, undefined, { syncQueue, mailProviders: { outlook } });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.db.delete(schema.users);
    jobs.length = 0;
    watches.length = 0;
    const [user] = await t.db.insert(schema.users).values({ email: "alex@acme.com", emailVerified: true }).returning();
    mailboxId = uuidv7();
    await t.db.insert(schema.mailboxes).values({
      id: mailboxId,
      userId: user!.id,
      provider: "outlook",
      providerAccountId: "oid-1",
      email: "alex@acme.com",
      displayName: "Acme",
      color: "blue",
      syncState: "synced",
      watchId: "sub-1",
      watchSecretHash: sha256(SECRET),
      ...tokenColumns(t.config.tokenKeys, mailboxId, { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }),
    });
  });

  const post = (url: string, value: object[]) => t.app.inject({ method: "POST", url, payload: { value } });
  const change = (fields: Record<string, unknown> = {}) => ({
    subscriptionId: "sub-1",
    clientState: SECRET,
    changeType: "created",
    resource: "Users/x/Messages/y",
    resourceData: { id: "y" },
    ...fields,
  });

  it.each(["/v1/webhooks/graph", "/v1/webhooks/graph/lifecycle"])("echoes the validation token as plain text on %s", async (url) => {
    const res = await t.app.inject({ method: "POST", url: `${url}?validationToken=Validation%3A%20Testing%20client%20application`, headers: { "content-type": "text/plain" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/plain/);
    expect(res.body).toBe("Validation: Testing client application");
  });

  it("queues one changes sync per mailbox for notifications with the right client state", async () => {
    expect((await post("/v1/webhooks/graph", [change(), change({ changeType: "updated" })])).statusCode).toBe(202);
    expect(jobs).toEqual([{ mailboxId, kind: "changes", since: "", processed: 0 }]);
  });

  it("acknowledges and drops notifications it can't verify", async () => {
    for (const value of [[change({ clientState: "guess" })], [change({ clientState: undefined })], [change({ subscriptionId: "sub-9" })]]) {
      expect((await post("/v1/webhooks/graph", value)).statusCode).toBe(202);
    }
    expect((await t.app.inject({ method: "POST", url: "/v1/webhooks/graph", payload: { nonsense: true } })).statusCode).toBe(202);
    expect(jobs).toEqual([]);
  });

  it("renews on reauthorizationRequired, syncs on missed, and ignores unverified events", async () => {
    const lifecycle = (lifecycleEvent: string, clientState = SECRET) => post("/v1/webhooks/graph/lifecycle", [{ subscriptionId: "sub-1", clientState, lifecycleEvent }]);
    expect((await lifecycle("reauthorizationRequired")).statusCode).toBe(202);
    expect(watches).toMatchObject([{ current: "sub-1", target: { kind: "webhook", notificationUrl: "https://api.example.com/v1/webhooks/graph" } }]);
    expect((await lifecycle("missed")).statusCode).toBe(202);
    expect(jobs).toEqual([{ mailboxId, kind: "changes", since: "", processed: 0 }]);
    expect((await lifecycle("subscriptionRemoved", "guess")).statusCode).toBe(202);
    expect(watches).toHaveLength(1);
  });
});

describe.skipIf(!hasServices)("graph push webhooks off", () => {
  it("has no Graph routes without a public webhook address", async () => {
    const t = await createTestApp();
    try {
      // Refused before routing (CSRF) or not found: either way nothing answers the handshake.
      const res = await t.app.inject({ method: "POST", url: "/v1/webhooks/graph?validationToken=x" });
      expect([403, 404]).toContain(res.statusCode);
    } finally {
      await t.close();
    }
  });
});
