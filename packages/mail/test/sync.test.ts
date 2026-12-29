import { createDb, schema } from "@clearbox/db";
import { resetTestDatabase } from "@clearbox/db/testing";
import { decryptField, fieldAad, parseKeyRing } from "@clearbox/shared/crypto";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ProviderError } from "@clearbox/providers";
import {
  eventStreamKey,
  failSyncJob,
  getBodies,
  markPending,
  markSyncFailed,
  mailboxContext,
  runSyncJob,
  saveThread,
  syncPage,
  tokenColumns,
  type SyncJob,
} from "../src";
import { fakeProvider } from "./fake-provider";
import { hoursAgo, ME, meta, mine, NOW } from "./meta";

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
const ring = () => parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);

describe.skipIf(!url)("mail sync (integration)", () => {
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
    const [user] = await db().insert(schema.users).values({ email: ME, emailVerified: true }).returning();
    userId = user!.id;
    const id = "0194a0c0-0000-7000-8000-000000000001";
    const [mailbox] = await db()
      .insert(schema.mailboxes)
      .values({
        id,
        userId,
        provider: "gmail",
        providerAccountId: "g-1",
        email: ME,
        displayName: "Alex",
        color: "#3b82f6",
        syncState: "syncing",
        ...tokenColumns(tokenKeys, id, {
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: new Date(Date.now() + 3_600_000),
          scopes: ["gmail.modify"],
        }),
      })
      .returning();
    mailboxId = mailbox!.id;
  });

  const deps = (provider: ReturnType<typeof fakeProvider>["provider"]) => ({
    db: db(),
    providers: { gmail: provider },
    tokenKeys,
    contentKeys,
    now: () => NOW,
    pageSize: 2,
  });
  const job = (): SyncJob => ({ mailboxId, kind: "initial", since: hoursAgo(24 * 30).toISOString(), processed: 0 });
  const mailbox = async () => (await db().select().from(schema.mailboxes).where(eq(schema.mailboxes.id, mailboxId)))[0]!;

  it("reads every page, reports progress and finishes synced", async () => {
    const { provider } = fakeProvider({
      t1: [meta({ providerThreadId: "t1" })],
      t2: [meta({ providerThreadId: "t2", subject: "Invoice 42" })],
      t3: [meta({ providerThreadId: "t3" }), mine({ providerThreadId: "t3", sentAt: hoursAgo(1) })],
    });

    const first = await syncPage(deps(provider), job());
    expect(first).toMatchObject({ next: { pageToken: "2", processed: 2, estimatedTotal: 3 } });
    const during = await mailbox();
    expect(during.syncState).toBe("syncing");
    expect(during.historyCursor).toBe("history-1");
    expect(during.syncProgress).toEqual({ percent: 67, label: "Read 2 of about 3 conversations" });

    const second = await syncPage(deps(provider), (first as { next: SyncJob }).next);
    expect(second).toEqual({ done: true });
    const after = await mailbox();
    expect(after).toMatchObject({ syncState: "synced", syncProgress: null, syncError: null });
    expect(after.lastSyncedAt).toEqual(NOW);

    const threads = await db().select().from(schema.threads);
    expect(threads).toHaveLength(3);
    const t3 = threads.find((t) => t.providerThreadId === "t3")!;
    expect(t3).toMatchObject({ messageCount: 2, lastMessageFromMe: true });
    // Content is stored encrypted, bound to its row.
    expect(t3.subjectEnc.toString("utf8")).not.toContain("Q3 review");
    expect(
      decryptField(contentKeys, { keyVersion: t3.contentKeyVersion, value: t3.subjectEnc }, fieldAad("threads", t3.id, "subject_enc")),
    ).toBe("Q3 review");

    const [c] = await db().select().from(schema.classifications).where(eq(schema.classifications.threadId, t3.id));
    expect(c).toMatchObject({ status: "waiting", source: "signal" });
  });

  it("removes a thread that disappeared between listing and reading", async () => {
    const { provider } = fakeProvider({ t1: [meta({ providerThreadId: "t1" })] });
    await syncPage(deps(provider), job());
    expect(await db().select().from(schema.threads)).toHaveLength(1);

    const gone = fakeProvider({});
    gone.provider.listThreadIds = async () => ({ items: ["t1"] });
    await syncPage(deps(gone.provider), job());
    expect(await db().select().from(schema.threads)).toHaveLength(0);
  });

  it("keeps the user's choices when a thread is saved again", async () => {
    const ctx = { db: db(), contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: NOW };
    const first = meta({ providerThreadId: "t1", sentAt: hoursAgo(5) });
    const threadId = await saveThread(ctx, "t1", [first]);
    await db()
      .update(schema.classifications)
      .set({ statusOverride: "done", statusOverrideAt: hoursAgo(1), userLockedPriority: true, priorityLevel: "low" })
      .where(eq(schema.classifications.threadId, threadId!));

    await saveThread(ctx, "t1", [first]);
    const [c] = await db().select().from(schema.classifications).where(eq(schema.classifications.threadId, threadId!));
    expect(c).toMatchObject({ status: "done", priorityLevel: "low", userLockedPriority: true });

    // A newer message reopens the conversation; the priority lock still holds.
    await saveThread(ctx, "t1", [first, meta({ providerThreadId: "t1", sentAt: hoursAgo(0.5) })]);
    const [reopened] = await db().select().from(schema.classifications).where(eq(schema.classifications.threadId, threadId!));
    expect(reopened!.status).toBe("needs_reply");
    expect(reopened!.priorityLevel).toBe("low");
    expect(await db().select().from(schema.messages).where(eq(schema.messages.threadId, threadId!))).toHaveLength(2);
  });

  it("stops quietly for a disconnected mailbox and records a final failure", async () => {
    const { provider, calls } = fakeProvider({ t1: [meta()] });
    await db().update(schema.mailboxes).set({ syncState: "disconnected" }).where(eq(schema.mailboxes.id, mailboxId));
    expect(await syncPage(deps(provider), job())).toEqual({ stopped: "disconnected" });
    expect(calls.list).toBe(0);

    await db().update(schema.mailboxes).set({ syncState: "syncing" }).where(eq(schema.mailboxes.id, mailboxId));
    await markSyncFailed(db(), mailboxId);
    expect(await mailbox()).toMatchObject({ syncState: "error", syncProgress: null });
  });

  it("caches bodies encrypted in Redis and serves repeats from the cache", async () => {
    const { provider, calls } = fakeProvider({}, { m1: "Hello there, can we meet at 3?" });
    const ctx = mailboxContext({ db: db(), tokenKeys, provider }, await mailbox());
    const bodyDeps = { redis, contentKeys, provider, ttlSeconds: 900 };
    const messages = [{ id: "0194a0c0-0000-7000-8000-0000000000aa", providerMessageId: "m1" }];

    const first = await getBodies(bodyDeps, ctx, messages);
    expect(first.get(messages[0]!.id)).toBe("Hello there, can we meet at 3?");
    const raw = await redis.get(`cb:body:${messages[0]!.id}`);
    expect(raw).not.toContain("Hello");
    expect(await redis.ttl(`cb:body:${messages[0]!.id}`)).toBeGreaterThan(800);

    const again = await getBodies(bodyDeps, ctx, messages);
    expect(again.get(messages[0]!.id)).toBe("Hello there, can we meet at 3?");
    expect(calls.getBodies).toHaveLength(1);
  });

  it("refreshes an expiring token and stores the new one encrypted", async () => {
    const { provider, calls } = fakeProvider({});
    await db()
      .update(schema.mailboxes)
      .set({ tokenExpiresAt: new Date(Date.now() + 30_000) })
      .where(eq(schema.mailboxes.id, mailboxId));
    const ctx = mailboxContext({ db: db(), tokenKeys, provider }, await mailbox());
    expect(await ctx.getAccessToken()).toBe("fresh");
    expect(await ctx.getAccessToken()).toBe("fresh");
    expect(calls.refresh).toBe(1);
    const stored = await mailbox();
    expect(stored.tokenExpiresAt.getTime()).toBeGreaterThan(Date.now() + 3_000_000);
    expect(stored.tokenCiphertext.toString("utf8")).not.toContain("fresh");
  });

  describe("runSyncJob", () => {
    const withRedis = (provider: ReturnType<typeof fakeProvider>["provider"]) => ({ ...deps(provider), redis });
    const lock = () => redis.get(`cb:lock:sync:${mailboxId}`);

    it("holds the mailbox for the whole chain and frees it at the end", async () => {
      const { provider } = fakeProvider({ t1: [meta()], t2: [meta()], t3: [meta()] });
      const first = await runSyncJob(withRedis(provider), job(), "start-1");
      expect(first).toMatchObject({ outcome: "next", next: { lock: "start-1" } });
      expect(await lock()).toBe("start-1");

      // A second sync while the chain runs is dropped.
      expect(await runSyncJob(withRedis(provider), { ...job(), kind: "recent" }, "start-2")).toEqual({ outcome: "busy" });

      const next = (first as { next: SyncJob }).next;
      expect(await runSyncJob(withRedis(provider), next, "page-2")).toEqual({ outcome: "done" });
      expect(await lock()).toBeNull();
    });

    it("lets a retry of the first page take the lock it already holds", async () => {
      const { provider } = fakeProvider({ t1: [meta()] });
      const failing = { ...provider, getThread: () => Promise.reject(new ProviderError("transient", "threads.get returned 503")) };
      await expect(runSyncJob(withRedis(failing), job(), "start-1")).rejects.toThrow(ProviderError);
      expect(await lock()).toBe("start-1");
      expect(await runSyncJob(withRedis(provider), job(), "start-1")).toEqual({ outcome: "done" });
    });

    it("disconnects the mailbox when access is revoked", async () => {
      const { provider } = fakeProvider({ t1: [meta()] });
      const revoked = { ...provider, listThreadIds: () => Promise.reject(new ProviderError("auth-revoked", "threads.list returned 401")) };
      expect(await runSyncJob(withRedis(revoked), job(), "start-1")).toEqual({ outcome: "disconnected" });
      expect((await mailbox()).syncState).toBe("disconnected");
      expect(await lock()).toBeNull();
    });

    it("records the error and frees the mailbox after the last attempt", async () => {
      await redis.set(`cb:lock:sync:${mailboxId}`, "start-1");
      await failSyncJob({ db: db(), redis }, job(), "start-1");
      expect((await mailbox()).syncState).toBe("error");
      expect(await lock()).toBeNull();
    });
  });

  describe("changes", () => {
    const changesJob = (): SyncJob => ({ mailboxId, kind: "changes", since: "", processed: 0 });
    const withRedis = (provider: ReturnType<typeof fakeProvider>["provider"]) => ({ ...deps(provider), redis });
    const statusOf = async (providerThreadId: string) => {
      const [row] = await db()
        .select({ status: schema.classifications.status, inInbox: schema.threads.inInbox, doneAt: schema.threads.doneAt })
        .from(schema.threads)
        .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
        .where(eq(schema.threads.providerThreadId, providerThreadId));
      return row;
    };

    async function firstSync(threads: Record<string, ReturnType<typeof meta>[]>) {
      const fake = fakeProvider(threads);
      await syncPage(withRedis(fake.provider), job());
      return fake;
    }

    it("re-reads the threads Gmail says changed: archiving there marks the thread done here", async () => {
      const threads = { t1: [meta({ providerThreadId: "t1" })], t2: [meta({ providerThreadId: "t2" })] };
      const fake = await firstSync(threads);
      expect((await statusOf("t1"))!.status).toBe("needs_reply");

      threads.t1 = [meta({ providerThreadId: "t1", inInbox: false, labels: [] })];
      fake.state.changes = { kind: "changes", providerThreadIds: ["t1"], nextCursor: "history-2" };
      await redis.del(eventStreamKey(userId));
      expect(await runSyncJob(withRedis(fake.provider), changesJob(), "poll-1")).toEqual({ outcome: "done" });

      expect((await statusOf("t1"))!.status).toBe("done");
      expect((await statusOf("t2"))!.status).toBe("needs_reply");
      expect((await mailbox()).historyCursor).toBe("history-2");
      const events = await redis.xrange(eventStreamKey(userId), "-", "+");
      expect(events.map(([, fields]) => JSON.parse(fields[1]!).type)).toEqual(["threads.changed"]);
    });

    it("reopens a thread moved back to the inbox in Gmail, even if it was done here", async () => {
      const threads = { t1: [meta({ providerThreadId: "t1", sentAt: hoursAgo(5) })] };
      const fake = await firstSync(threads);
      // Done in Clearbox, then archived in Gmail by the provider action.
      await db().update(schema.threads).set({ doneAt: hoursAgo(1) });
      await db().update(schema.classifications).set({ status: "done", statusOverride: "done", statusOverrideAt: hoursAgo(1) });
      threads.t1 = [meta({ providerThreadId: "t1", sentAt: hoursAgo(5), inInbox: false, labels: [] })];
      fake.state.changes = { kind: "changes", providerThreadIds: ["t1"], nextCursor: "h2" };
      await syncPage(withRedis(fake.provider), changesJob());
      expect(await statusOf("t1")).toMatchObject({ status: "done", inInbox: false });

      threads.t1 = [meta({ providerThreadId: "t1", sentAt: hoursAgo(5) })];
      fake.state.changes = { kind: "changes", providerThreadIds: ["t1"], nextCursor: "h3" };
      await syncPage(withRedis(fake.provider), changesJob());
      expect(await statusOf("t1")).toMatchObject({ status: "needs_reply", inInbox: true, doneAt: null });
    });

    it("re-reads the threads of messages Outlook says were deleted for good", async () => {
      const threads: Record<string, ReturnType<typeof meta>[]> = {
        t1: [meta({ providerThreadId: "t1", providerMessageId: "a1", sentAt: hoursAgo(5) }), meta({ providerThreadId: "t1", providerMessageId: "a2" })],
        t2: [meta({ providerThreadId: "t2", providerMessageId: "b1" })],
      };
      const fake = await firstSync(threads);
      threads.t1 = [threads.t1![0]!];
      delete threads.t2;
      fake.state.changes = { kind: "changes", providerThreadIds: [], removedMessageIds: ["a2", "b1", "unknown"], nextCursor: "h2" };
      await syncPage(withRedis(fake.provider), changesJob());
      const rows = await db()
        .select({ thread: schema.threads.providerThreadId, message: schema.messages.providerMessageId })
        .from(schema.messages)
        .innerJoin(schema.threads, eq(schema.messages.threadId, schema.threads.id));
      expect(rows).toEqual([{ thread: "t1", message: "a1" }]);
      expect(await db().select().from(schema.threads)).toHaveLength(1);
    });

    it("leaves alone a thread with an edit still on its way to Gmail", async () => {
      const threads = { t1: [meta({ providerThreadId: "t1" })] };
      const fake = await firstSync(threads);
      await db().update(schema.threads).set({ unread: false });
      await markPending(redis, mailboxId, ["t1"]);
      fake.state.changes = { kind: "changes", providerThreadIds: ["t1"], nextCursor: "h2" };
      await syncPage(withRedis(fake.provider), changesJob());
      expect((await db().select().from(schema.threads))[0]!.unread).toBe(false);
    });

    it("resyncs the window when Gmail no longer has the history, under the same lock", async () => {
      const fake = await firstSync({ t1: [meta({ providerThreadId: "t1" })] });
      fake.state.changes = { kind: "resync-required" };
      const result = await runSyncJob(withRedis(fake.provider), changesJob(), "poll-1");
      expect(result).toMatchObject({ outcome: "next", next: { kind: "resync", lock: "poll-1", processed: 0 } });
      const next = (result as { next: SyncJob }).next;
      expect(Math.round((NOW.getTime() - new Date(next.since).getTime()) / 86_400_000)).toBe(90);
      expect(await runSyncJob(withRedis(fake.provider), next, "x")).toEqual({ outcome: "done" });
      expect(await redis.get(`cb:lock:sync:${mailboxId}`)).toBeNull();
    });

    it("needs a resync when the first sync never set a cursor, or never finished", async () => {
      const { provider } = fakeProvider({});
      expect(await syncPage(withRedis(provider), changesJob())).toEqual({ resync: true });
      await db().update(schema.mailboxes).set({ historyCursor: "history-1" }).where(eq(schema.mailboxes.id, mailboxId));
      expect(await syncPage(withRedis(provider), changesJob())).toEqual({ resync: true });
    });

    it("clears an earlier sync error once a poll works", async () => {
      const fake = await firstSync({ t1: [meta({ providerThreadId: "t1" })] });
      await markSyncFailed(db(), mailboxId);
      await syncPage(withRedis(fake.provider), changesJob());
      expect(await mailbox()).toMatchObject({ syncState: "synced", syncError: null });
    });
  });
});
