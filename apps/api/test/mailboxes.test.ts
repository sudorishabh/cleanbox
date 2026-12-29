import { schema } from "@clearbox/db";
import { countBackfill, countBackfillDone, decryptMailboxTokens, type SyncJob, type SyncQueue } from "@clearbox/mail";
import { ProviderError, type MailProvider, type TokenSet } from "@clearbox/providers";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/sessions";
import { defaultDisplayName, sortingProgress } from "../src/routes/mailboxes";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";
const GMAIL_MODIFY = "https://www.googleapis.com/auth/gmail.modify";

/** A Gmail stand-in: consent returns whatever account and scopes the test sets. */
function fakeGmail() {
  const state = {
    account: { providerAccountId: "g-123", email: "alex@acme.com", name: "Alex" },
    scopes: ["openid", "email", GMAIL_MODIFY],
    revoked: [] as string[],
    watches: [] as string[],
    stopped: 0,
    exchangeError: null as ProviderError | null,
  };
  const tokens = (): TokenSet => ({
    accessToken: "access-1",
    refreshToken: "refresh-1",
    expiresAt: new Date(Date.now() + 3_600_000),
    scopes: state.scopes,
  });
  const provider = {
    provider: "gmail",
    scopes: ["openid", "email", GMAIL_MODIFY],
    requiredScopes: [GMAIL_MODIFY],
    authorizeUrl: (p: { state: string; loginHint?: string }) =>
      `https://accounts.google.test/auth?state=${p.state}${p.loginHint ? `&login_hint=${p.loginHint}` : ""}`,
    async exchangeCode() {
      if (state.exchangeError) throw state.exchangeError;
      return { tokens: tokens(), profile: state.account };
    },
    async revoke(token: string) {
      state.revoked.push(token);
    },
    async watch(_ctx: unknown, topicName: string) {
      state.watches.push(topicName);
      return { cursor: "history-9", expiresAt: new Date(Date.now() + 7 * 86_400_000) };
    },
    async stopWatch() {
      state.stopped++;
    },
  } as unknown as MailProvider;
  return { provider, state };
}

describe.skipIf(!hasServices)("mailboxes (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const gmail = fakeGmail();
  const jobs: SyncJob[] = [];
  const syncQueue: SyncQueue = { enqueue: async (j) => void jobs.push(j), close: async () => {} };
  let userId: string;
  let session: { cookie: string; csrf: string };

  beforeAll(async () => {
    t = await createTestApp({}, undefined, { mailProviders: { gmail: gmail.provider }, syncQueue });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    await t.db.delete(schema.auditLog);
    jobs.length = 0;
    gmail.state.revoked.length = 0;
    gmail.state.watches.length = 0;
    gmail.state.stopped = 0;
    gmail.state.scopes = ["openid", "email", GMAIL_MODIFY];
    gmail.state.account = { providerAccountId: "g-123", email: "alex@acme.com", name: "Alex" };
    gmail.state.exchangeError = null;
    const [user] = await t.db.insert(schema.users).values({ email: "alex@acme.com", emailVerified: true }).returning();
    userId = user!.id;
    const s = await createSession(t.db, t.config.sessionSecrets, userId);
    session = { cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken };
  });

  const post = (url: string, payload: object = {}) =>
    t.app.inject({
      method: "POST",
      url,
      payload,
      headers: { cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf },
    });

  /** Starts a connect and returns what Google would redirect back with. */
  async function startConnect(url = "/v1/mailboxes/connect", payload: object = { provider: "gmail" }) {
    const res = await post(url, payload);
    expect(res.statusCode).toBe(200);
    const authorizeUrl = new URL(res.json().authorizeUrl);
    const state = authorizeUrl.searchParams.get("state")!;
    const stateCookie = res.cookies.find((c) => c.name === "cb_oauth_state")!;
    expect(stateCookie).toMatchObject({ value: state, path: "/v1/mailboxes/oauth", httpOnly: true });
    return { state, authorizeUrl };
  }

  const callback = (state: string, extra = "") =>
    t.app.inject({
      method: "GET",
      url: `/v1/mailboxes/oauth/google/callback?code=abc&state=${state}${extra}`,
      headers: { cookie: `${session.cookie}; cb_oauth_state=${state}` },
    });

  it("connects Gmail, stores tokens encrypted and starts the initial sync", async () => {
    const { state } = await startConnect();
    const res = await callback(state);
    expect(res.statusCode).toBe(303);
    const [mailbox] = await t.db.select().from(schema.mailboxes);
    expect(res.headers.location).toBe(`${ORIGIN}/onboarding?mailbox=${mailbox!.id}`);
    expect(mailbox).toMatchObject({
      userId,
      provider: "gmail",
      email: "alex@acme.com",
      displayName: "Acme",
      color: "blue",
      syncState: "syncing",
      grantedScopes: gmail.state.scopes,
    });
    expect(mailbox!.tokenCiphertext.toString("utf8")).not.toContain("refresh-1");
    expect(decryptMailboxTokens(t.config.tokenKeys, mailbox!)).toMatchObject({ refreshToken: "refresh-1" });

    expect(jobs).toEqual([{ mailboxId: mailbox!.id, kind: "initial", since: expect.any(String), processed: 0 }]);
    const days = (Date.now() - new Date(jobs[0]!.since).getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(90);

    const audit = await t.db.select().from(schema.auditLog);
    expect(audit.map((a) => [a.action, a.mailboxProvider])).toEqual([["mailbox.connect", "gmail"]]);

    const list = await t.app.inject({ method: "GET", url: "/v1/mailboxes", headers: { cookie: session.cookie } });
    expect(list.json()).toEqual([
      expect.objectContaining({ id: mailbox!.id, syncState: "syncing", syncProgress: { percent: 0, label: "Starting" } }),
    ]);
    expect(JSON.stringify(list.json())).not.toMatch(/token|refresh|access-1/i);
  });

  it("shows how far AI sorting of a synced mailbox's backlog has got", async () => {
    const { state } = await startConnect();
    await callback(state);
    const [mailbox] = await t.db.select().from(schema.mailboxes);
    await t.db.update(schema.mailboxes).set({ syncState: "synced", syncProgress: null }).where(eq(schema.mailboxes.id, mailbox!.id));
    await countBackfill(t.redis, mailbox!.id, 1840);
    for (let i = 0; i < 120; i++) await countBackfillDone(t.redis, mailbox!.id);

    const list = (await t.app.inject({ method: "GET", url: "/v1/mailboxes", headers: { cookie: session.cookie } })).json();
    expect(list[0]).toMatchObject({ syncState: "synced", syncProgress: { percent: 6, label: "Sorting with AI: 120 of 1,840" } });

    // Disconnecting forgets it.
    await t.app.inject({ method: "DELETE", url: `/v1/mailboxes/${mailbox!.id}`, headers: { cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf } });
    expect(await t.redis.exists(`cb:ai:progress:${mailbox!.id}`)).toBe(0);
  });

  it("refuses a grant without mail access and revokes it", async () => {
    gmail.state.scopes = ["openid", "email"];
    const { state } = await startConnect();
    const res = await callback(state);
    expect(res.headers.location).toBe(`${ORIGIN}/onboarding?connect_error=missing_scope`);
    expect(gmail.state.revoked).toEqual(["refresh-1"]);
    expect(await t.db.select().from(schema.mailboxes)).toHaveLength(0);
  });

  it("rejects a callback without the browser's state cookie, and states are single-use", async () => {
    const { state } = await startConnect();
    const forged = await t.app.inject({
      method: "GET",
      url: `/v1/mailboxes/oauth/google/callback?code=abc&state=${state}`,
      headers: { cookie: session.cookie },
    });
    expect(forged.headers.location).toContain("connect_error=state_mismatch");

    expect((await callback(state)).headers.location).toContain("?mailbox=");
    expect((await callback(state)).headers.location).toContain("connect_error=state_expired");
  });

  it("only lets the user who started a connect finish it", async () => {
    const { state } = await startConnect();
    const [other] = await t.db.insert(schema.users).values({ email: "sam@acme.com" }).returning();
    const s = await createSession(t.db, t.config.sessionSecrets, other!.id);
    const res = await t.app.inject({
      method: "GET",
      url: `/v1/mailboxes/oauth/google/callback?code=abc&state=${state}`,
      headers: { cookie: `cb_session=${s.cookieValue}; cb_oauth_state=${state}` },
    });
    expect(res.headers.location).toContain("connect_error=session_changed");
    expect(await t.db.select().from(schema.mailboxes)).toHaveLength(0);
  });

  it("passes on a denied consent and a failed exchange without details", async () => {
    let { state } = await startConnect();
    expect((await callback(state, "&error=access_denied")).headers.location).toContain("connect_error=access_denied");

    gmail.state.exchangeError = new ProviderError("invalid-request", "token returned 400");
    ({ state } = await startConnect());
    expect((await callback(state)).headers.location).toContain("connect_error=connect_failed");
  });

  it("reconnects the same account with a login hint, and refuses a different one", async () => {
    const first = await startConnect();
    await callback(first.state);
    const [mailbox] = await t.db.select().from(schema.mailboxes);
    await t.db
      .update(schema.mailboxes)
      .set({ syncState: "disconnected", lastSyncedAt: new Date() })
      .where(eq(schema.mailboxes.id, mailbox!.id));
    jobs.length = 0;

    const again = await startConnect(`/v1/mailboxes/${mailbox!.id}/reconnect`, {});
    expect(again.authorizeUrl.searchParams.get("login_hint")).toBe("alex@acme.com");
    const res = await callback(again.state);
    expect(res.headers.location).toBe(`${ORIGIN}/settings?mailbox=${mailbox!.id}`);
    expect((await t.db.select().from(schema.mailboxes))[0]).toMatchObject({ syncState: "syncing", syncError: null });
    expect(jobs).toMatchObject([{ kind: "recent" }]);

    gmail.state.account = { providerAccountId: "g-999", email: "other@acme.com", name: "Other" };
    const wrong = await startConnect(`/v1/mailboxes/${mailbox!.id}/reconnect`, {});
    expect((await callback(wrong.state)).headers.location).toBe(`${ORIGIN}/settings?connect_error=wrong_account`);
    expect(await t.db.select().from(schema.mailboxes)).toHaveLength(1);
  });

  it("syncs, renames and disconnects only the user's own mailboxes", async () => {
    const { state } = await startConnect();
    await callback(state);
    const [mailbox] = await t.db.select().from(schema.mailboxes);
    jobs.length = 0;

    const sync = await post(`/v1/mailboxes/${mailbox!.id}/sync`);
    expect(sync.statusCode).toBe(202);
    expect(jobs).toHaveLength(1);
    // Once synced, Sync now reads Gmail's change history.
    await t.db.update(schema.mailboxes).set({ lastSyncedAt: new Date(), historyCursor: "history-1" }).where(eq(schema.mailboxes.id, mailbox!.id));
    await post(`/v1/mailboxes/${mailbox!.id}/sync`);
    expect(jobs.at(-1)).toEqual({ mailboxId: mailbox!.id, kind: "changes", since: "", processed: 0 });
    // No Gmail push configured: no watch started or stopped.
    expect(gmail.state.watches).toEqual([]);

    const patch = await t.app.inject({
      method: "PATCH",
      url: `/v1/mailboxes/${mailbox!.id}`,
      payload: { displayName: "Work", color: "teal" },
      headers: { cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf },
    });
    expect(patch.json()).toMatchObject({ displayName: "Work", color: "teal" });

    // Someone else's session can't see or touch it.
    const [other] = await t.db.insert(schema.users).values({ email: "sam@acme.com" }).returning();
    const s = await createSession(t.db, t.config.sessionSecrets, other!.id);
    const foreign = await t.app.inject({
      method: "DELETE",
      url: `/v1/mailboxes/${mailbox!.id}`,
      headers: { cookie: `cb_session=${s.cookieValue}`, origin: ORIGIN, "x-csrf-token": s.csrfToken },
    });
    expect(foreign.statusCode).toBe(404);

    const del = await t.app.inject({
      method: "DELETE",
      url: `/v1/mailboxes/${mailbox!.id}`,
      headers: { cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf },
    });
    expect(del.statusCode).toBe(204);
    expect(gmail.state.revoked).toEqual(["refresh-1"]);
    expect(gmail.state.stopped).toBe(0);
    expect(await t.db.select().from(schema.mailboxes)).toHaveLength(0);
    const audit = await t.db.select().from(schema.auditLog);
    expect(audit.map((a) => a.action).sort()).toEqual(["mailbox.connect", "mailbox.disconnect"]);
  });

  it("refuses to sync a disconnected mailbox", async () => {
    const { state } = await startConnect();
    await callback(state);
    const [mailbox] = await t.db.select().from(schema.mailboxes);
    await t.db.update(schema.mailboxes).set({ syncState: "disconnected" }).where(eq(schema.mailboxes.id, mailbox!.id));
    const res = await post(`/v1/mailboxes/${mailbox!.id}/sync`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("reconnect_required");
  });

  it("names mailboxes after their organization", () => {
    expect(defaultDisplayName("alex@gmail.com")).toBe("Gmail");
    expect(defaultDisplayName("alex@example.co.uk")).toBe("Example");
    expect(defaultDisplayName("a@acme.com")).toBe("Acme");
  });
  describe("with Gmail push set up", () => {
    let plain: typeof t;
    beforeAll(async () => {
      plain = t;
      t = await createTestApp(
        {
          GOOGLE_PUBSUB_TOPIC: "projects/p/topics/gmail",
          GOOGLE_PUBSUB_PUSH_AUDIENCE: "https://api.example.com/v1/webhooks/gmail",
          GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT: "push@p.iam.gserviceaccount.com",
        },
        undefined,
        { mailProviders: { gmail: gmail.provider }, syncQueue },
      );
    });
    afterAll(async () => {
      await t.close();
      t = plain;
    });

    it("watches a mailbox once connected, and stops watching it on disconnect", async () => {
      const { state } = await startConnect();
      await callback(state);
      expect(gmail.state.watches).toEqual(["projects/p/topics/gmail"]);
      const [mailbox] = await t.db.select().from(schema.mailboxes);
      expect(mailbox!.watchExpiresAt).not.toBeNull();

      const del = await t.app.inject({
        method: "DELETE",
        url: `/v1/mailboxes/${mailbox!.id}`,
        headers: { cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf },
      });
      expect(del.statusCode).toBe(204);
      expect(gmail.state.stopped).toBe(1);
    });
  });
});

describe("sortingProgress", () => {
  it("rounds down, so it never shows 100% early", () => {
    expect(sortingProgress({ done: 1839, total: 1840 })).toEqual({ percent: 99, label: "Sorting with AI: 1,839 of 1,840" });
  });
});
