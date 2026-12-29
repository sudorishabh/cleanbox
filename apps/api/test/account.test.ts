import { schema } from "@clearbox/db";
import { runExportJob, saveThread, tokenColumns } from "@clearbox/mail";
import type { MailProvider, ProviderMessageMeta } from "@clearbox/providers";
import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/sessions";
import { auditUserRef } from "../src/auth/users";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";

const meta = (email: string): ProviderMessageMeta => ({
  providerMessageId: "m1",
  providerThreadId: "t1",
  internetMessageId: "first@partner.com",
  subject: "Q3 review",
  snippet: "Can we move the review?",
  from: { name: "Priya Shah", email: "priya@partner.com" },
  to: [{ email }],
  cc: [],
  sentAt: new Date(Date.now() - 3_600_000),
  sentByUser: false,
  labels: ["INBOX"],
  inInbox: true,
  isSpam: false,
  isRead: true,
  isStarred: false,
  attachments: [],
  automated: false,
  hasCalendarPart: false,
});

describe.skipIf(!hasServices)("deleting an account (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const revoked: string[] = [];
  const gmail = {
    provider: "gmail",
    requiredScopes: [],
    async revoke(refreshToken: string) {
      revoked.push(refreshToken);
    },
  } as unknown as MailProvider;

  beforeAll(async () => {
    t = await createTestApp({}, undefined, { mailProviders: { gmail } });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    await t.db.delete(schema.auditLog);
    revoked.length = 0;
    t.queued.exports.length = 0;
  });

  /** A user with one Gmail mailbox, one synced thread and a session. */
  async function person(email: string) {
    const [user] = await t.db.insert(schema.users).values({ email, emailVerified: true }).returning();
    const mailboxId = uuidv7();
    await t.db.insert(schema.mailboxes).values({
      id: mailboxId,
      userId: user!.id,
      provider: "gmail",
      providerAccountId: `g-${email}`,
      email,
      displayName: email,
      color: "blue",
      syncState: "synced",
      ...tokenColumns(t.config.tokenKeys, mailboxId, { accessToken: "a", refreshToken: `refresh-${email}`, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }),
    });
    const threadId = (await saveThread(
      { db: t.db, contentKeys: t.config.contentKeys, mailbox: { id: mailboxId, userId: user!.id, email }, followUpDays: 3, now: new Date() },
      "t1",
      [meta(email)],
    ))!;
    const s = await createSession(t.db, t.config.sessionSecrets, user!.id);
    return { userId: user!.id, mailboxId, threadId, cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken };
  }

  const remove = (who: { cookie: string; csrf: string }, payload?: object) =>
    t.app.inject({ method: "DELETE", url: "/v1/me", payload, headers: { cookie: who.cookie, origin: ORIGIN, "x-csrf-token": who.csrf } });

  it("revokes the mailboxes, deletes everything of the user's, and keeps only an anonymous audit entry", async () => {
    const alex = await person("alex@acme.com");
    const sam = await person("sam@acme.com");
    await t.redis.set(`cb:ai:summary:${alex.threadId}:m`, "x");
    await t.redis.set(`cb:events:${alex.userId}`, "x");
    await t.redis.set(`cb:events:${sam.userId}`, "x");

    expect((await remove(alex)).statusCode).toBe(400);
    const res = await remove(alex, { confirm: true });
    expect(res.statusCode).toBe(204);
    expect(res.headers["set-cookie"]).toBeDefined();

    expect(revoked).toEqual(["refresh-alex@acme.com"]);
    expect(await t.db.select().from(schema.users).where(eq(schema.users.id, alex.userId))).toEqual([]);
    expect(await t.db.select().from(schema.mailboxes).where(eq(schema.mailboxes.id, alex.mailboxId))).toEqual([]);
    expect(await t.db.select().from(schema.threads).where(eq(schema.threads.userId, alex.userId))).toEqual([]);
    expect(await t.db.select().from(schema.sessions).where(eq(schema.sessions.userId, alex.userId))).toEqual([]);
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { cookie: alex.cookie } })).statusCode).toBe(401);

    const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "user.delete"));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.userRef).toEqual(auditUserRef(t.config.auditHmacKey, alex.userId));

    expect((await t.redis.keys("cb:*")).sort()).toEqual([`cb:events:${sam.userId}`]);
    expect(await t.db.select().from(schema.threads).where(eq(schema.threads.userId, sam.userId))).toHaveLength(1);
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { cookie: sam.cookie } })).statusCode).toBe(200);
  });

  it("exports the user's data for one download, to that user only", async () => {
    const alex = await person("alex@acme.com");
    const sam = await person("sam@acme.com");
    const headers = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, origin: ORIGIN, "x-csrf-token": who.csrf });
    const get = (who: { cookie: string }, path: string) => t.app.inject({ method: "GET", url: path, headers: { cookie: who.cookie } });

    const started = await t.app.inject({ method: "POST", url: "/v1/me/export", headers: headers(alex) });
    expect(started.statusCode).toBe(202);
    const { id } = started.json() as { id: string };
    expect((await get(alex, `/v1/me/export/${id}`)).json()).toEqual({ id, state: "pending" });
    expect((await get(alex, `/v1/me/export/${id}/file`)).statusCode).toBe(409);

    expect(t.queued.exports).toEqual([{ userId: alex.userId, exportId: id }]);
    await runExportJob({ db: t.db, redis: t.redis, contentKeys: t.config.contentKeys }, t.queued.exports[0]!);
    expect((await get(alex, `/v1/me/export/${id}`)).json()).toEqual({ id, state: "ready" });
    expect((await get(sam, `/v1/me/export/${id}`)).statusCode).toBe(404);

    const file = await get(alex, `/v1/me/export/${id}/file`);
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-disposition"]).toMatch(/^attachment; filename="clearbox-export-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(file.headers["cache-control"]).toBe("no-store");
    const data = file.json() as { user: { id: string }; threads: { subject: string }[] };
    expect(data.user.id).toBe(alex.userId);
    expect(data.threads.map((x) => x.subject)).toEqual(["Q3 review"]);
    expect((await get(alex, `/v1/me/export/${id}/file`)).statusCode).toBe(404);

    const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "data.export"));
    expect(audit.map((a) => a.userRef)).toEqual([auditUserRef(t.config.auditHmacKey, alex.userId)]);
  });

  it("needs a signed-in user", async () => {
    expect((await t.app.inject({ method: "DELETE", url: "/v1/me", payload: { confirm: true }, headers: { origin: ORIGIN } })).statusCode).toBe(401);
  });
});
