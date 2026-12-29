import { loadAiConfig, type AiConfig, type LlmProvider, type StructuredRequest, type StructuredResult } from "@clearbox/ai";
import { createDb, schema } from "@clearbox/db";
import { openActionItem, openMeeting, openReason } from "@clearbox/db/sealed";
import { resetTestDatabase } from "@clearbox/db/testing";
import type { ClassificationWire } from "@clearbox/shared";
import { parseKeyRing } from "@clearbox/shared/crypto";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  aiProgress,
  countBackfill,
  countBackfillDone,
  eventStreamKey,
  runClassifyJob,
  saveThread,
  syncPage,
  tokenColumns,
  type ClassifyDeps,
  type SyncJob,
} from "../src";
import { fakeProvider } from "./fake-provider";
import { hoursAgo, ME, meta, mine, NOW } from "./meta";

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
const ring = () => parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);

const TASK: ClassificationWire = {
  type: "task",
  response_expectation: "from_me",
  priority: { level: "medium", reasons: ["Asks for a decision"] },
  action_items: [{ text: "Confirm the new review time", due: "2026-12-29T09:00:00Z" }],
  meeting: null,
  reason: "Priya asks you to confirm a new time.",
  confidence: 0.88,
};

/** A model that answers from a script and records what it was sent. */
function fakeLlm(answer: () => Partial<StructuredResult<ClassificationWire>> = () => ({})) {
  const requests: StructuredRequest<unknown>[] = [];
  const llm: LlmProvider = {
    async structured<T>(r: StructuredRequest<T>) {
      requests.push(r as StructuredRequest<unknown>);
      return {
        ok: true,
        output: TASK,
        responseId: `resp_${requests.length}`,
        model: "gpt-6-luna",
        usage: { inputTokens: 1000, cachedTokens: 400, outputTokens: 250, reasoningTokens: 150 },
        latencyMs: 900,
        ...answer(),
      } as StructuredResult<T>;
    },
  };
  return { llm, requests };
}

describe.skipIf(!url)("AI classification (integration)", () => {
  let handle: ReturnType<typeof createDb>;
  let redis: Redis;
  const tokenKeys = ring();
  const contentKeys = ring();
  const db = () => handle.db;
  let mailboxId: string;
  let userId: string;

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
    const [user] = await db().insert(schema.users).values({ email: ME, emailVerified: true, name: "Alex Kim" }).returning();
    userId = user!.id;
    const id = "0194a0c0-0000-7000-8000-000000000001";
    await db()
      .insert(schema.mailboxes)
      .values({
        id,
        userId,
        provider: "gmail",
        providerAccountId: "g-1",
        email: ME,
        displayName: "Alex",
        color: "#3b82f6",
        syncState: "synced",
        ...tokenColumns(tokenKeys, id, {
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: new Date(Date.now() + 3_600_000),
          scopes: ["gmail.modify"],
        }),
      });
    mailboxId = id;
  });

  const ai = (over: Partial<AiConfig> = {}): AiConfig => ({ ...loadAiConfig({ OPENAI_API_KEY: "sk-test-00000000000000000000" }), ...over });

  function setup(threads: Parameters<typeof fakeProvider>[0], bodies: Record<string, string> = {}, llm = fakeLlm(), config = ai()) {
    const { provider, calls } = fakeProvider(threads, bodies);
    const queued: string[] = [];
    const deps: ClassifyDeps = {
      db: db(),
      redis,
      providers: { gmail: provider },
      tokenKeys,
      contentKeys,
      now: () => NOW,
      llm: llm.llm,
      ai: config,
      bodyTtlSeconds: 60,
      classify: async (ids) => {
        queued.push(...ids);
      },
    };
    return { deps, calls, queued, requests: llm.requests };
  }

  const sync = (deps: ClassifyDeps) =>
    syncPage(deps, { mailboxId, kind: "initial", since: hoursAgo(24 * 30).toISOString(), processed: 0 } satisfies SyncJob);
  /** Stored rows with their sealed text opened, as the app reads them. */
  const classification = async (threadId: string) => {
    const [c] = await db().select().from(schema.classifications).where(eq(schema.classifications.threadId, threadId));
    return { ...c!, reason: openReason(contentKeys, c!) };
  };
  const job = (threadId: string) => ({ threadId, mailboxId, userId });

  it("queues only threads signals couldn't sort", async () => {
    const { deps, queued } = setup({
      t1: [meta({ providerThreadId: "t1" })],
      t2: [meta({ providerThreadId: "t2", listUnsubscribe: { mailto: "u@list.example", oneClick: false }, listId: "news.example" })],
      t3: [meta({ providerThreadId: "t3", subject: "Your invoice INV-22" })],
    });
    await sync(deps);
    const threads = await db().select().from(schema.threads);
    const t1 = threads.find((t) => t.providerThreadId === "t1")!;
    expect(queued).toEqual([t1.id]);
  });

  it("stores the answer, adjusts status and priority, and records usage", async () => {
    const m1 = meta({ providerThreadId: "t1", sentAt: hoursAgo(30), from: { name: "Priya Shah", email: "priya@acme.com" } });
    const m2 = mine({ providerThreadId: "t1", sentAt: hoursAgo(20) });
    const m3 = meta({ providerThreadId: "t1", sentAt: hoursAgo(2) });
    const { deps, calls, queued, requests } = setup(
      { t1: [m1, m2, m3] },
      { [m1.providerMessageId]: "first", [m2.providerMessageId]: "Does 2pm work?", [m3.providerMessageId]: "Could we do 3pm instead?" },
    );
    await sync(deps);
    const threadId = queued[0]!;

    expect(await runClassifyJob(deps, job(threadId))).toBe("classified");

    // Only the last two bodies are read, through the encrypted cache.
    expect(calls.getBodies).toEqual([[m2.providerMessageId, m3.providerMessageId]]);
    const email = requests[0]!.input[1]!;
    expect(email).toContain("<last_message>Could we do 3pm instead?</last_message>");
    expect(email).toContain('<previous_message from="me" excerpt="Does 2pm work?" />');
    expect(email).not.toContain("first");
    expect(requests[0]!.input[0]).toContain("Name: Alex Kim");
    expect(requests[0]!.input[0]).toContain("Time zone: UTC");

    const c = await classification(threadId);
    expect(c).toMatchObject({
      type: "task",
      responseExpectation: "from_me",
      status: "needs_reply",
      source: "ai",
      model: "gpt-6-luna",
      unsure: false,
      confidence: 0.88,
      reason: "Priya asks you to confirm a new time.",
      // Medium (50) plus a deadline within two days (15).
      priorityLevel: "medium",
      priorityScore: 65,
      priorityReasons: ["Due within 2 days", "Asks for a decision"],
    });
    const items = (await db().select().from(schema.actionItems).where(eq(schema.actionItems.threadId, threadId))).map((a) => ({
      ...a,
      text: openActionItem(contentKeys, a),
    }));
    expect(items).toMatchObject([{ text: "Confirm the new review time", source: "ai", done: false }]);
    expect(items[0]!.dueAt).toEqual(new Date("2026-12-29T09:00:00Z"));
    expect(Buffer.concat([c.reasonEnc, items[0]!.textEnc]).toString("latin1")).not.toMatch(/Priya asks|Confirm the new/);

    const [usage] = await db().select().from(schema.aiUsage);
    expect(usage).toMatchObject({ userId, day: "2026-12-28", feature: "classify", model: "gpt-6-luna", requests: 1, inputTokens: 1000, cachedTokens: 400, outputTokens: 250, reasoningTokens: 150, latencyMsTotal: 900 });

    const events = await redis.xrange(eventStreamKey(userId), "-", "+");
    expect(events.at(-1)?.[1]).toContain(JSON.stringify({ type: "threads.changed", threadIds: [threadId], removedIds: [] }));
  });

  it("reads dates in the user's time zone", async () => {
    await db().update(schema.users).set({ timezone: "America/New_York" }).where(eq(schema.users.id, userId));
    const { deps, queued, requests } = setup({ t1: [meta({ providerThreadId: "t1", sentAt: hoursAgo(2) })] });
    await sync(deps);
    await runClassifyJob(deps, job(queued[0]!));
    expect(requests[0]!.input[0]).toContain("Time zone: America/New_York");
    // 12:00 UTC on 28 December is still the 28th in New York.
    expect(requests[0]!.input[0]).toContain("Today: 2026-12-28");
  });

  it("keeps the answer when the thread is saved again, until a new message arrives", async () => {
    const m1 = meta({ providerThreadId: "t1", sentAt: hoursAgo(2) });
    const { deps, queued } = setup({ t1: [m1] });
    await sync(deps);
    const threadId = queued[0]!;
    await runClassifyJob(deps, job(threadId));

    const ctx = { db: db(), contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: NOW, needsAi: (id: string) => queued.push(id) };
    await saveThread(ctx, "t1", [{ ...m1, isRead: true }]);
    expect(await classification(threadId)).toMatchObject({ type: "task", source: "ai", status: "needs_reply", priorityScore: 65 });
    expect(queued).toHaveLength(1);

    // Archived in Gmail: the kept answer still yields done.
    await saveThread(ctx, "t1", [{ ...m1, inInbox: false, labels: [] }]);
    expect(await classification(threadId)).toMatchObject({ type: "task", source: "ai", status: "done" });

    // A reply from me: signals take over again, and the thread goes back to the model.
    await saveThread(ctx, "t1", [m1, mine({ providerThreadId: "t1", sentAt: hoursAgo(1) })]);
    expect(await classification(threadId)).toMatchObject({ source: "signal", model: null, status: "waiting" });
    expect(queued).toEqual([threadId, threadId]);
  });

  it("marks a low-confidence answer Unsure", async () => {
    const { deps, queued } = setup({ t1: [meta({ providerThreadId: "t1" })] }, {}, fakeLlm(() => ({ output: { ...TASK, confidence: 0.4 } })));
    await sync(deps);
    await runClassifyJob(deps, job(queued[0]!));
    expect(await classification(queued[0]!)).toMatchObject({ type: "task", unsure: true, confidence: 0.4 });
  });

  it("marks a refusal Unsure, keeps the signal sort and still counts the tokens", async () => {
    const { deps, queued } = setup({ t1: [meta({ providerThreadId: "t1" })] }, {}, fakeLlm(() => ({ ok: false, reason: "refusal" }) as never));
    await sync(deps);
    const before = await classification(queued[0]!);
    expect(await runClassifyJob(deps, job(queued[0]!))).toBe("unsure");
    const after = await classification(queued[0]!);
    expect(after).toMatchObject({ unsure: true, type: before.type, status: before.status, model: "gpt-6-luna" });
    expect(await db().select().from(schema.aiUsage)).toHaveLength(1);
    // Billed once: running it again doesn't call the model.
    expect(await runClassifyJob(deps, job(queued[0]!))).toBe("skipped");
  });

  it("stops calling the model once today's token limit is reached", async () => {
    const llm = fakeLlm();
    const { deps, queued } = setup({ t1: [meta({ providerThreadId: "t1" })] }, {}, llm, ai({ dailyTokenLimitPerUser: 1000 }));
    await sync(deps);
    await db().insert(schema.aiUsage).values({ userId, day: "2026-12-28", feature: "classify", model: "gpt-6-luna", requests: 3, inputTokens: 900, outputTokens: 100 });
    expect(await runClassifyJob(deps, job(queued[0]!))).toBe("limit");
    expect(llm.requests).toHaveLength(0);
    expect(await classification(queued[0]!)).toMatchObject({ unsure: true, model: null, reason: "Sorted without AI: today's AI limit is reached." });
  });

  it("does nothing when the user switched auto-categorize off", async () => {
    const llm = fakeLlm();
    const { deps, queued } = setup({ t1: [meta({ providerThreadId: "t1" })] }, {}, llm);
    await sync(deps);
    await db().insert(schema.settings).values({ userId, data: { ai: { autoCategorize: false } } });
    expect(await runClassifyJob(deps, job(queued[0]!))).toBe("skipped");
    expect(llm.requests).toHaveLength(0);
  });

  it("keeps a type the user chose and the priority they set", async () => {
    const { deps, queued } = setup({ t1: [meta({ providerThreadId: "t1" })] });
    await sync(deps);
    await db()
      .update(schema.classifications)
      .set({ type: "event", userLockedType: true, priorityLevel: "low", priorityScore: 20, userLockedPriority: true })
      .where(eq(schema.classifications.threadId, queued[0]!));
    await runClassifyJob(deps, job(queued[0]!));
    expect(await classification(queued[0]!)).toMatchObject({
      type: "event",
      source: "user",
      unsure: false,
      priorityLevel: "low",
      responseExpectation: "from_me",
      status: "needs_reply",
    });
  });

  it("shows the model only this user's corrections", async () => {
    const { deps, queued, requests } = setup({ t1: [meta({ providerThreadId: "t1" })] });
    await sync(deps);
    const [other] = await db().insert(schema.users).values({ email: "someone@else.example", emailVerified: true }).returning();
    const otherMailbox = "0194a0c0-0000-7000-8000-000000000002";
    await db().insert(schema.mailboxes).values({
      id: otherMailbox,
      userId: other!.id,
      provider: "gmail",
      providerAccountId: "g-2",
      email: "someone@else.example",
      displayName: "Other",
      color: "#000000",
      syncState: "synced",
      ...tokenColumns(tokenKeys, otherMailbox, { accessToken: "a", refreshToken: "r", expiresAt: new Date(), scopes: [] }),
    });
    const [message] = await db().select().from(schema.messages).where(eq(schema.messages.threadId, queued[0]!));
    await db().insert(schema.aiFeedback).values([
      { userId, mailboxId, messageId: message!.id, senderDomain: "acme.com", field: "type", fromValue: null, toValue: "task" },
      { userId: other!.id, mailboxId: otherMailbox, senderDomain: "secret.example", field: "type", fromValue: "task", toValue: "spam" },
    ]);
    await runClassifyJob(deps, job(queued[0]!));
    const context = requests[0]!.input[0]!;
    expect(context).toContain('<example sender_domain="acme.com" subject="Q3 review" preview="Can we move the review to 3pm?">');
    expect(context).not.toContain("secret.example");
  });

  it("classifies again when a message arrives during the call", async () => {
    const m1 = meta({ providerThreadId: "t1", sentAt: hoursAgo(5) });
    const ctx = { db: db(), contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: NOW };
    const llm = fakeLlm();
    const { deps, queued } = setup({ t1: [m1] }, {}, {
      requests: llm.requests,
      llm: {
        async structured(r) {
          if (llm.requests.length === 0) await saveThread(ctx, "t1", [m1, meta({ providerThreadId: "t1", sentAt: hoursAgo(1) })]);
          return llm.llm.structured(r);
        },
      },
    });
    await sync(deps);
    expect(await runClassifyJob(deps, job(queued[0]!))).toBe("classified");
    expect(llm.requests).toHaveLength(2);
    const [last] = (await db().select().from(schema.messages).where(eq(schema.messages.threadId, queued[0]!))).sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
    expect((await classification(queued[0]!)).classifiedMessageId).toBe(last!.id);
  });

  it("stores a meeting the model found", async () => {
    const meeting = {
      title: "Q3 review",
      start: "2027-01-05T15:00:00Z",
      end: "2027-01-05T15:30:00Z",
      all_day: false,
      location: null,
      join_url: "https://meet.example/abc",
      change: "reschedule" as const,
    };
    const llm = fakeLlm(() => ({ output: { ...TASK, type: "meeting", response_expectation: "none", action_items: [], meeting } }));
    const { deps, queued } = setup({ t1: [meta({ providerThreadId: "t1" })] }, {}, llm);
    await sync(deps);
    await runClassifyJob(deps, job(queued[0]!));
    const rows = (
      await db().select().from(schema.meetings).where(and(eq(schema.meetings.threadId, queued[0]!), eq(schema.meetings.source, "ai")))
    ).map((m) => ({ ...m, ...openMeeting(contentKeys, m) }));
    expect(rows).toMatchObject([
      { kind: "meeting", change: "reschedule", title: "Q3 review", joinUrl: "https://meet.example/abc", rsvp: "needs_action", organizer: { email: "priya@acme.com" } },
    ]);
    expect(await classification(queued[0]!)).toMatchObject({ type: "meeting", status: "fyi" });
  });

  it("decrypts the stored subject only to build the prompt", async () => {
    const { deps, queued, requests } = setup({ t1: [meta({ providerThreadId: "t1", subject: "Board pack" })] });
    await sync(deps);
    const [t] = await db().select().from(schema.threads).where(eq(schema.threads.id, queued[0]!));
    expect(t!.subjectEnc.toString("utf8")).not.toContain("Board pack");
    await runClassifyJob(deps, job(queued[0]!));
    expect(requests[0]!.input[1]).toContain("<subject>Board pack</subject>");
  });
});

describe.skipIf(!url)("AI sorting progress", () => {
  let redis: Redis;
  beforeAll(() => {
    redis = new Redis(redisUrl);
  });
  afterAll(async () => {
    await redis?.quit();
  });

  it("counts a backfill down to nothing", async () => {
    await redis.flushdb();
    expect(await aiProgress(redis, "mb")).toBeNull();
    await countBackfill(redis, "mb", 3);
    await countBackfillDone(redis, "mb");
    expect(await aiProgress(redis, "mb")).toEqual({ done: 1, total: 3 });
    await countBackfillDone(redis, "mb");
    await countBackfillDone(redis, "mb");
    expect(await aiProgress(redis, "mb")).toBeNull();
    expect(await redis.exists("cb:ai:progress:mb")).toBe(0);
  });
});
