import { LlmError, type LlmProvider, type StructuredRequest, type StructuredResult } from "@clearbox/ai";
import { schema } from "@clearbox/db";
import { saveThread, tokenColumns } from "@clearbox/mail";
import type { MailProvider, ProviderMessageMeta } from "@clearbox/providers";
import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/sessions";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";
const ME = "alex@acme.com";
const LONG = "Hi Alex, an update on the review. ".repeat(14) + "Can we move it to Thursday?";

const ANSWERS: Record<string, unknown> = {
  summary: { summary: "Priya asks to move the review to Thursday." },
  smart_replies: { replies: ["Thursday works.", "Could we do Friday?", "What time?"] },
  draft: { text: "Hi Priya,\n\nThursday works.\n\nAlex" },
  rewrite: { text: "Thursday works for me." },
  search: {
    statuses: [],
    types: ["receipt"],
    priorities: [],
    account_names: ["Acme"],
    label_names: ["Clients"],
    vip_only: false,
    unread_only: false,
    has_attachment: false,
    date_from: null,
    date_to: null,
    from: null,
    query: null,
  },
  briefing: { paragraphs: ["You owe Priya a reply."] },
};

/** Answers each feature from a script; `fail` makes the next calls throw or refuse. */
function fakeLlm() {
  const state = { calls: [] as string[], fail: null as Error | "refusal" | null };
  const llm: LlmProvider = {
    async structured<T>(r: StructuredRequest<T>) {
      state.calls.push(r.feature);
      if (state.fail instanceof Error) throw state.fail;
      const base = { responseId: "resp", model: r.model, usage: { inputTokens: 500, cachedTokens: 0, outputTokens: 80, reasoningTokens: 20 }, latencyMs: 300 };
      if (state.fail === "refusal") return { ...base, ok: false, reason: "refusal" } as StructuredResult<T>;
      return { ...base, ok: true, output: ANSWERS[r.feature] } as StructuredResult<T>;
    },
  };
  return { llm, state };
}

function meta(over: Partial<ProviderMessageMeta> = {}): ProviderMessageMeta {
  return {
    providerMessageId: "m1",
    providerThreadId: "t1",
    subject: "Q3 review",
    snippet: "Can we move it?",
    from: { name: "Priya Shah", email: "priya@partner.com" },
    to: [{ email: ME }],
    cc: [],
    sentAt: new Date(Date.now() - 3_600_000),
    sentByUser: false,
    labels: ["INBOX", "UNREAD"],
    inInbox: true,
    isSpam: false,
    isRead: false,
    isStarred: false,
    attachments: [],
    automated: false,
    hasCalendarPart: false,
    ...over,
  };
}

const gmail = {
  provider: "gmail",
  requiredScopes: [],
  async getBodies(_ctx: unknown, ids: string[]) {
    return ids.map((providerMessageId) => ({ providerMessageId, text: LONG }));
  },
} as unknown as MailProvider;

describe.skipIf(!hasServices)("AI routes (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let off: Awaited<ReturnType<typeof createTestApp>>;
  const model = fakeLlm();
  let userId: string;
  let mailboxId: string;
  let threadId: string;
  let session: { cookie: string; csrf: string };

  beforeAll(async () => {
    t = await createTestApp({ AI_DAILY_TOKEN_LIMIT_PER_USER: "10000" }, undefined, { mailProviders: { gmail }, llm: model.llm });
  });
  afterAll(async () => {
    await off?.close();
    await t?.close();
  });

  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    Object.assign(model.state, { calls: [], fail: null });
    const [user] = await t.db.insert(schema.users).values({ email: ME, emailVerified: true, name: "Alex Kim" }).returning();
    userId = user!.id;
    mailboxId = uuidv7();
    await t.db.insert(schema.mailboxes).values({
      id: mailboxId,
      userId,
      provider: "gmail",
      providerAccountId: "g-1",
      email: ME,
      displayName: "Acme",
      color: "blue",
      syncState: "synced",
      ...tokenColumns(t.config.tokenKeys, mailboxId, { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }),
    });
    threadId = (await saveThread(
      { db: t.db, contentKeys: t.config.contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: new Date() },
      "t1",
      [meta()],
    ))!;
    const s = await createSession(t.db, t.config.sessionSecrets, userId);
    session = { cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken };
  });

  const get = (app: typeof t.app, url: string) => app.inject({ method: "GET", url, headers: { cookie: session.cookie } });
  const send = (method: "PATCH" | "POST", url: string, payload: object = {}, app = t.app) =>
    app.inject({ method, url, payload, headers: { cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf } });

  it("serves each feature", async () => {
    expect((await send("POST", `/v1/threads/${threadId}/summary`)).json()).toEqual({ summary: "Priya asks to move the review to Thursday." });
    expect((await send("POST", `/v1/threads/${threadId}/smart-replies`, { tone: "friendly" })).json()).toEqual({
      replies: ["Thursday works.", "Could we do Friday?", "What time?"],
    });
    expect((await send("POST", "/v1/ai/draft-reply", { threadId, tone: "formal" })).json()).toEqual({ text: "Hi Priya,\n\nThursday works.\n\nAlex" });
    expect((await send("POST", "/v1/ai/rewrite", { text: "thursday ok", mode: "grammar" })).json()).toEqual({ text: "Thursday works for me." });
    expect((await send("POST", "/v1/search/parse", { text: "acme receipts", labels: [{ id: "l1", name: "Clients" }] })).json()).toEqual({
      types: ["receipt"],
      accountIds: [mailboxId],
      labelIds: ["l1"],
    });
    const briefing = (await get(t.app, "/v1/briefing")).json();
    expect(briefing).toMatchObject({ paragraphs: ["You owe Priya a reply."], greeting: expect.stringMatching(/^Good (morning|afternoon|evening), Alex$/) });
    expect(model.state.calls).toEqual(["summary", "smart_replies", "draft", "rewrite", "search", "briefing"]);
  });

  it("checks input and ownership, and needs the CSRF token", async () => {
    expect((await send("POST", "/v1/ai/rewrite", { text: " ", mode: "grammar" })).statusCode).toBe(400);
    expect((await send("POST", "/v1/ai/rewrite", { text: "hi", mode: "shout" })).statusCode).toBe(400);
    expect((await send("POST", "/v1/ai/rewrite", { text: "x".repeat(8001), mode: "shorten" })).statusCode).toBe(400);
    expect((await send("POST", "/v1/ai/draft-reply", { threadId, tone: "rude" })).statusCode).toBe(400);
    expect((await send("POST", `/v1/threads/${uuidv7()}/summary`)).statusCode).toBe(404);
    const noCsrf = await t.app.inject({ method: "POST", url: `/v1/threads/${threadId}/summary`, headers: { cookie: session.cookie, origin: ORIGIN } });
    expect(noCsrf.statusCode).toBe(403);
    expect((await t.app.inject({ method: "GET", url: "/v1/briefing" })).statusCode).toBe(401);
    expect(model.state.calls).toEqual([]);
  });

  it("says when the daily limit is reached", async () => {
    await t.db.insert(schema.aiUsage).values({ userId, day: new Date().toISOString().slice(0, 10), feature: "classify", model: "gpt-6-luna", requests: 20, inputTokens: 9000, outputTokens: 1000 });
    const res = await send("POST", "/v1/ai/rewrite", { text: "thursday ok", mode: "grammar" });
    expect(res.statusCode).toBe(429);
    expect(res.json().error).toMatchObject({ code: "ai_limit", message: "Daily AI limit reached. AI features are back tomorrow." });
    expect(model.state.calls).toEqual([]);
  });

  it("maps model failures to clear errors", async () => {
    model.state.fail = "refusal";
    expect((await send("POST", "/v1/ai/rewrite", { text: "hi", mode: "grammar" })).json().error.code).toBe("ai_no_answer");

    model.state.fail = new LlmError("rate_limited", 20_000, 429);
    const busy = await send("POST", "/v1/ai/rewrite", { text: "hi", mode: "grammar" });
    expect(busy.statusCode).toBe(503);
    expect(busy.headers["retry-after"]).toBe("20");
    expect(busy.json().error.code).toBe("ai_busy");

    model.state.fail = new LlmError("auth", undefined, 401);
    const broken = await send("POST", "/v1/ai/rewrite", { text: "hi", mode: "grammar" });
    expect(broken.statusCode).toBe(502);
    expect(broken.json().error).toMatchObject({ code: "ai_unavailable", message: "AI features aren't working right now." });
  });

  it("reports whether AI is on, and stores the browser's time zone", async () => {
    expect((await get(t.app, "/v1/me")).json().features).toEqual({ ai: true });
    expect((await send("PATCH", "/v1/me", { timezone: "Asia/Kolkata" })).statusCode).toBe(204);
    const [user] = await t.db.select().from(schema.users).where(eq(schema.users.id, userId));
    expect(user!.timezone).toBe("Asia/Kolkata");
    expect((await send("PATCH", "/v1/me", { timezone: "Mars/Olympus" })).statusCode).toBe(400);
    expect((await send("PATCH", "/v1/me", { timezone: "UTC", name: "x" })).statusCode).toBe(400);
  });

  it("answers 503 and reports AI off without a key", async () => {
    off = await createTestApp({}, undefined, { mailProviders: { gmail } });
    // createTestApp wiped the database; sign in again on the second app.
    const [user] = await off.db.insert(schema.users).values({ email: ME, emailVerified: true }).returning();
    const s = await createSession(off.db, off.config.sessionSecrets, user!.id);
    session = { cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken };
    expect((await get(off.app, "/v1/me")).json().features).toEqual({ ai: false });
    const res = await send("POST", "/v1/ai/rewrite", { text: "hi", mode: "grammar" }, off.app);
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("ai_off");
  });
});
