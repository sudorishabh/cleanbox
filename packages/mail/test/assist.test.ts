import { loadAiConfig, type AiConfig, type LlmProvider, type StructuredRequest, type StructuredResult } from "@clearbox/ai";
import { createDb, schema } from "@clearbox/db";
import { resetTestDatabase } from "@clearbox/db/testing";
import { parseKeyRing } from "@clearbox/shared/crypto";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AssistError,
  briefingForUser,
  featureUser,
  followUpNudge,
  parseSearchForUser,
  purgeBriefings,
  rewriteForUser,
  syncPage,
  setFollowUp,
  threadDraftReply,
  threadSmartReplies,
  threadSummary,
  tokenColumns,
  type AssistDeps,
  type SyncJob,
} from "../src";
import { fakeProvider } from "./fake-provider";
import { hoursAgo, ME, meta, mine, NOW } from "./meta";

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
const ring = () => parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);

const ANSWERS: Record<string, unknown> = {
  summary: { summary: "Priya moved the review to Thursday at 3pm and asks you to confirm." },
  smart_replies: { replies: ["Thursday works.", "Could we do Friday?", "Who else is joining?"] },
  draft: { text: "Hi Priya,\n\nThursday at 3pm works.\n\nAlex" },
  rewrite: { text: "Thursday works for me." },
  nudge: { text: "Hi Priya,\n\nAny news on the review time?\n\nAlex" },
  search: {
    statuses: ["needs_reply"],
    types: [],
    priorities: [],
    account_names: ["Work"],
    label_names: ["Clients"],
    vip_only: false,
    unread_only: false,
    has_attachment: false,
    date_from: null,
    date_to: null,
    from: "priya",
    query: null,
  },
  briefing: { paragraphs: ["You owe Priya an answer about Thursday's review."] },
};

/** A model that answers each feature from a script and records what it was sent. */
function fakeLlm(answer: (r: StructuredRequest<unknown>) => Partial<StructuredResult<unknown>> = () => ({})) {
  const requests: StructuredRequest<unknown>[] = [];
  const llm: LlmProvider = {
    async structured<T>(r: StructuredRequest<T>) {
      requests.push(r as StructuredRequest<unknown>);
      return {
        ok: true,
        output: ANSWERS[r.feature],
        responseId: `resp_${requests.length}`,
        model: r.model,
        usage: { inputTokens: 800, cachedTokens: 0, outputTokens: 120, reasoningTokens: 40 },
        latencyMs: 400,
        ...answer(r as StructuredRequest<unknown>),
      } as StructuredResult<T>;
    },
  };
  return { llm, requests };
}

const LONG = "Hi Alex, quick update on the design review. ".repeat(12) + "Could we move it to Thursday at 3pm instead?";

describe.skipIf(!url)("on-demand AI features (integration)", () => {
  let handle: ReturnType<typeof createDb>;
  let redis: Redis;
  const tokenKeys = ring();
  const contentKeys = ring();
  const db = () => handle.db;
  let userId: string;
  const mailboxId = "0194a0c0-0000-7000-8000-000000000001";

  beforeAll(async () => {
    await resetTestDatabase(url!);
    handle = createDb(url!, { max: 3 });
    redis = new Redis(redisUrl);
  });
  afterAll(async () => {
    await Promise.allSettled([handle?.close(), redis?.quit()]);
  });
  beforeEach(async () => {
    await redis.flushdb();
    await db().delete(schema.users);
    const [user] = await db()
      .insert(schema.users)
      .values({ email: ME, emailVerified: true, name: "Alex Kim", timezone: "Asia/Kolkata" })
      .returning();
    userId = user!.id;
    await db()
      .insert(schema.mailboxes)
      .values({
        id: mailboxId,
        userId,
        provider: "gmail",
        providerAccountId: "g-1",
        email: ME,
        displayName: "Work",
        color: "#3b82f6",
        syncState: "synced",
        ...tokenColumns(tokenKeys, mailboxId, {
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: new Date(Date.now() + 3_600_000),
          scopes: ["gmail.modify"],
        }),
      });
  });

  const ai = (over: Partial<AiConfig> = {}): AiConfig => ({ ...loadAiConfig({ OPENAI_API_KEY: "sk-test-00000000000000000000" }), ...over });

  async function setup(threads: Parameters<typeof fakeProvider>[0], bodies: Record<string, string>, llm = fakeLlm(), config = ai()) {
    const { provider, calls } = fakeProvider(threads, bodies);
    const deps: AssistDeps = {
      db: db(),
      redis,
      providers: { gmail: provider },
      tokenKeys,
      contentKeys,
      now: () => NOW,
      llm: llm.llm,
      ai: config,
      bodyTtlSeconds: 60,
    };
    await syncPage(deps, { mailboxId, kind: "initial", since: hoursAgo(24 * 30).toISOString(), processed: 0 } satisfies SyncJob);
    const rows = await db().select().from(schema.threads);
    const id = (providerThreadId: string) => rows.find((t) => t.providerThreadId === providerThreadId)!.id;
    return { deps, calls, requests: llm.requests, id };
  }

  const priya = { name: "Priya Shah", email: "priya@acme.com" };

  it("summarizes once per last message, from the bodies, and records usage", async () => {
    const m1 = mine({ providerThreadId: "t1", sentAt: hoursAgo(20) });
    const m2 = meta({ providerThreadId: "t1", sentAt: hoursAgo(2), from: priya });
    const { deps, requests, id } = await setup({ t1: [m1, m2] }, { [m1.providerMessageId]: "Does Tuesday work?", [m2.providerMessageId]: LONG });

    const summary = await threadSummary(deps, userId, id("t1"));
    expect(summary).toBe("Priya moved the review to Thursday at 3pm and asks you to confirm.");
    expect(await threadSummary(deps, userId, id("t1"))).toBe(summary);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ feature: "summary", model: "gpt-6-luna" });
    expect(requests[0]!.input[0]).toContain("Time zone: Asia/Kolkata");
    expect(requests[0]!.input[1]).toContain("Could we move it to Thursday at 3pm instead?");
    expect(requests[0]!.input[1]).toContain("Does Tuesday work?");

    // The cache holds no plain text.
    const keys = await redis.keys("cb:ai:summary:*");
    expect(keys).toHaveLength(1);
    expect(await redis.get(keys[0]!)).not.toContain("Thursday");

    const [usage] = await db().select().from(schema.aiUsage);
    expect(usage).toMatchObject({ userId, feature: "summary", requests: 1, inputTokens: 800, outputTokens: 120 });
  });

  it("asks again after a new message", async () => {
    const m1 = meta({ providerThreadId: "t1", sentAt: hoursAgo(5), from: priya });
    const threads = { t1: [m1] };
    const bodies: Record<string, string> = { [m1.providerMessageId]: LONG };
    const { deps, requests, id } = await setup(threads, bodies);
    await threadSummary(deps, userId, id("t1"));

    const m2 = meta({ providerThreadId: "t1", sentAt: hoursAgo(1), from: priya });
    threads.t1.push(m2);
    bodies[m2.providerMessageId] = LONG;
    await syncPage(deps, { mailboxId, kind: "initial", since: hoursAgo(24 * 30).toISOString(), processed: 0 });
    await threadSummary(deps, userId, id("t1"));
    expect(requests).toHaveLength(2);
  });

  it("makes no call for a thread too short to summarize", async () => {
    const m1 = meta({ providerThreadId: "t1", from: priya });
    const { deps, requests, id } = await setup({ t1: [m1] }, { [m1.providerMessageId]: "Thanks, see you then." });
    expect(await threadSummary(deps, userId, id("t1"))).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it("refuses another user's thread", async () => {
    const m1 = meta({ providerThreadId: "t1", from: priya });
    const { deps, id } = await setup({ t1: [m1] }, { [m1.providerMessageId]: LONG });
    const [other] = await db().insert(schema.users).values({ email: "sam@example.com", emailVerified: true }).returning();
    await expect(threadSummary(deps, other!.id, id("t1"))).rejects.toMatchObject({ code: "not_found" });
  });

  it("caches smart replies per tone, and drafts fresh with the strong model", async () => {
    const m1 = meta({ providerThreadId: "t1", from: priya });
    const { deps, requests, id } = await setup({ t1: [m1] }, { [m1.providerMessageId]: LONG });

    expect(await threadSmartReplies(deps, userId, id("t1"), "friendly")).toEqual(["Thursday works.", "Could we do Friday?", "Who else is joining?"]);
    await threadSmartReplies(deps, userId, id("t1"), "friendly");
    await threadSmartReplies(deps, userId, id("t1"), "formal");
    expect(requests.map((r) => r.feature)).toEqual(["smart_replies", "smart_replies"]);

    await threadDraftReply(deps, userId, id("t1"), "concise");
    expect(await threadDraftReply(deps, userId, id("t1"), "concise")).toBe("Hi Priya,\n\nThursday at 3pm works.\n\nAlex");
    expect(requests.filter((r) => r.feature === "draft").map((r) => r.model)).toEqual(["gpt-6.1-sol", "gpt-6.1-sol"]);
  });

  it("drafts a nudge for an open follow-up with the strong model, and only for its owner", async () => {
    const m1 = meta({ providerThreadId: "t1", from: priya, sentAt: hoursAgo(30) });
    const m2 = mine({ providerThreadId: "t1", to: [priya], sentAt: hoursAgo(26) });
    const { deps, requests, id } = await setup({ t1: [m1, m2] }, { [m1.providerMessageId]: LONG, [m2.providerMessageId]: "Here are the numbers." });
    const { row } = (await setFollowUp(db(), userId, id("t1"), 1, hoursAgo(26)))!;

    expect(await followUpNudge(deps, userId, row.id, "friendly")).toBe("Hi Priya,\n\nAny news on the review time?\n\nAlex");
    expect(requests.map((r) => [r.feature, r.model])).toEqual([["nudge", "gpt-6.1-sol"]]);
    const [other] = await db().insert(schema.users).values({ email: "sam@example.com", emailVerified: true }).returning();
    await expect(followUpNudge(deps, other!.id, row.id, "friendly")).rejects.toMatchObject({ code: "not_found" });
  });

  it("stops at the daily limit without calling the model", async () => {
    const m1 = meta({ providerThreadId: "t1", from: priya });
    const { deps, requests, id } = await setup({ t1: [m1] }, { [m1.providerMessageId]: LONG }, fakeLlm(), ai({ dailyTokenLimitPerUser: 500 }));
    await rewriteForUser(deps, userId, "thursday is ok for me i think", "grammar");
    const error = await threadSummary(deps, userId, id("t1")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AssistError);
    expect(error).toMatchObject({ code: "limit", message: "Daily AI limit reached. AI features are back tomorrow." });
    expect(requests).toHaveLength(1);
  });

  it("reports an unusable answer, records it, and doesn't cache it", async () => {
    const m1 = meta({ providerThreadId: "t1", from: priya });
    const llm = fakeLlm(() => ({ ok: false, reason: "refusal" }) as never);
    const { deps, requests, id } = await setup({ t1: [m1] }, { [m1.providerMessageId]: LONG }, llm);
    await expect(threadSummary(deps, userId, id("t1"))).rejects.toMatchObject({ code: "no_answer" });
    await expect(threadSummary(deps, userId, id("t1"))).rejects.toMatchObject({ code: "no_answer" });
    expect(requests).toHaveLength(2);
    const [usage] = await db().select().from(schema.aiUsage);
    expect(usage).toMatchObject({ feature: "summary", requests: 2 });
  });

  it("parses a search into a filter of the user's own accounts and labels, once a day", async () => {
    const { deps, requests } = await setup({}, {});
    const labels = [{ id: "label-1", name: "Clients" }];
    const filter = await parseSearchForUser(deps, userId, "what does Priya need from me in Work", labels);
    expect(filter).toEqual({ statuses: ["needs_reply"], accountIds: [mailboxId], labelIds: ["label-1"], from: "priya" });
    await parseSearchForUser(deps, userId, "  What does Priya need from me in Work ", labels);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ feature: "search", effort: "none" });
    expect(requests[0]!.input[0]).toContain(`Accounts: Work, ${ME}`);
    expect(requests[0]!.input[0]).toContain("Labels: Clients");
  });

  it("writes the briefing from metadata once a day, stored encrypted", async () => {
    const m1 = meta({ providerThreadId: "t1", from: priya, subject: "Design review time" });
    const { deps, requests, calls } = await setup({ t1: [m1] }, { [m1.providerMessageId]: LONG });
    calls.getBodies.length = 0;

    const briefing = await briefingForUser(deps, userId);
    // 12:00 UTC is 17:30 in Kolkata.
    expect(briefing).toEqual({
      generatedAt: NOW.toISOString(),
      greeting: "Good evening, Alex",
      paragraphs: ["You owe Priya an answer about Thursday's review."],
    });
    expect(await briefingForUser(deps, userId)).toEqual(briefing);
    expect(requests).toHaveLength(1);
    const facts = requests[0]!.input[0]!;
    expect(facts).toContain("Date: 2026-12-28 (Monday)");
    expect(facts).toContain('from="Priya Shah" subject="Design review time"');
    expect(facts).not.toContain("quick update");
    expect(calls.getBodies).toEqual([]);

    const [row] = await db().select().from(schema.briefings).where(eq(schema.briefings.userId, userId));
    expect(row!.forDate).toBe("2026-12-28");
    expect(JSON.stringify(row!.content)).not.toContain("Priya");

    expect(await purgeBriefings(db(), new Date(NOW.getTime() + 8 * 86_400_000))).toBe(1);
  });

  it("falls back to UTC for a time zone Intl doesn't know", async () => {
    await db().update(schema.users).set({ timezone: "Mars/Olympus" }).where(eq(schema.users.id, userId));
    expect(await featureUser(db(), userId)).toEqual({ name: "Alex Kim", timeZone: "UTC" });
  });
});
