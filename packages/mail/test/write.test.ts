import { createDb, schema } from "@clearbox/db";
import { resetTestDatabase } from "@clearbox/db/testing";
import { parseKeyRing, sha256 } from "@clearbox/shared/crypto";
import { ProviderError, type MailProvider, type WatchTarget } from "@clearbox/providers";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  actionsFor,
  cancelScheduledSend,
  eventStreamKey,
  failActionJob,
  failSendJob,
  graphNotificationMailbox,
  mailboxesToPoll,
  onGraphLifecycle,
  markPending,
  overdueSends,
  pendingAmong,
  renewWatches,
  runActionJob,
  runSendJob,
  saveThread,
  scheduleSend,
  SendError,
  sendBackoff,
  sendNow,
  tokenColumns,
} from "../src";
import { fakeProvider } from "./fake-provider";
import { hoursAgo, ME, meta, NOW } from "./meta";

describe("actionsFor", () => {
  const state = { inInbox: true, providerSpam: false, unread: false, starred: true };

  it("turns the saved state into provider actions for the fields that changed", () => {
    expect(actionsFor({ ...state, inInbox: false }, ["inbox"])).toEqual([{ kind: "archive" }]);
    expect(actionsFor(state, ["inbox", "unread", "starred"])).toEqual([
      { kind: "unarchive" },
      { kind: "read", value: true },
      { kind: "star", value: true },
    ]);
  });

  it("puts spam first and lets it decide the inbox", () => {
    expect(actionsFor({ ...state, inInbox: false, providerSpam: true }, ["spam", "inbox"])).toEqual([{ kind: "spam" }]);
    expect(actionsFor({ ...state, inInbox: false }, ["spam", "inbox"])).toEqual([{ kind: "not-spam" }, { kind: "archive" }]);
  });
});

describe("sendBackoff", () => {
  it("spreads five attempts over about half an hour, or waits as long as the provider asks", () => {
    const delays = [1, 2, 3, 4].map((n) => sendBackoff(n));
    expect(delays).toEqual([120_000, 240_000, 480_000, 960_000]);
    expect(delays.reduce((a, b) => a + b, 0)).toBe(30 * 60_000);
    expect(sendBackoff(1, new ProviderError("rate-limited", "429", 45_000))).toBe(45_000);
  });
});

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
const ring = () => parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);

describe.skipIf(!url)("writing to the provider (integration)", () => {
  let handle: ReturnType<typeof createDb>;
  let redis: Redis;
  const tokenKeys = ring();
  const contentKeys = ring();
  const db = () => handle.db;
  const mailboxId = "0194a0c0-0000-7000-8000-000000000001";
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
    await db()
      .insert(schema.mailboxes)
      .values({
        id: mailboxId,
        userId,
        provider: "gmail",
        providerAccountId: "g-1",
        email: ME,
        displayName: "Alex",
        color: "#3b82f6",
        syncState: "synced",
        historyCursor: "history-1",
        ...tokenColumns(tokenKeys, mailboxId, {
          accessToken: "access",
          refreshToken: "refresh",
          expiresAt: new Date(Date.now() + 3_600_000),
          scopes: ["gmail.modify"],
        }),
      });
  });

  const deps = (provider: MailProvider) => ({
    db: db(),
    redis,
    providers: { gmail: provider, outlook: provider },
    tokenKeys,
    contentKeys,
    now: () => NOW,
  });
  const saveCtx = () => ({ db: db(), contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: NOW });
  const thread = async (id: string) => (await db().select().from(schema.threads).where(eq(schema.threads.id, id)))[0]!;
  const events = async () => (await redis.xrange(eventStreamKey(userId), "-", "+")).map(([, f]) => JSON.parse(f[1]!));
  const setMailbox = (values: Partial<typeof schema.mailboxes.$inferInsert>) =>
    db().update(schema.mailboxes).set(values).where(eq(schema.mailboxes.id, mailboxId));

  describe("thread edits", () => {
    it("archives in Gmail what was marked done here, then lets sync read the thread again", async () => {
      const fake = fakeProvider({});
      const id = (await saveThread(saveCtx(), "t1", [meta()]))!;
      await db().update(schema.threads).set({ inInbox: false }).where(eq(schema.threads.id, id));
      await markPending(redis, mailboxId, ["t1"]);

      const result = await runActionJob(deps(fake.provider), { mailboxId, threadId: id, providerThreadId: "t1", fields: ["inbox"] });
      expect(result).toBe("applied");
      expect(fake.calls.actions).toEqual([{ threadId: "t1", actions: [{ kind: "archive" }] }]);
      expect(await pendingAmong(redis, mailboxId, ["t1"])).toEqual(new Set());
    });

    it("sends the latest saved state, so an edit and its undo can't land in the wrong order", async () => {
      const fake = fakeProvider({});
      const id = (await saveThread(saveCtx(), "t1", [meta()]))!;
      // Done, then Undo: both jobs run after the undo was saved, and both leave it in the inbox.
      const job = { mailboxId, threadId: id, providerThreadId: "t1", fields: ["inbox" as const] };
      await runActionJob(deps(fake.provider), job);
      await runActionJob(deps(fake.provider), job);
      expect(fake.calls.actions.map((a) => a.actions)).toEqual([[{ kind: "unarchive" }], [{ kind: "unarchive" }]]);
    });

    it("keeps the edit pending while it retries, and shows Gmail's state again after the last attempt", async () => {
      const fake = fakeProvider({ t1: [meta()] });
      fake.provider.applyActions = async () => {
        throw new ProviderError("transient", "threads.modify returned 503");
      };
      const id = (await saveThread(saveCtx(), "t1", [meta()]))!;
      await db().update(schema.threads).set({ inInbox: false, doneAt: NOW }).where(eq(schema.threads.id, id));
      await markPending(redis, mailboxId, ["t1"]);
      const job = { mailboxId, threadId: id, providerThreadId: "t1", fields: ["inbox" as const] };

      await expect(runActionJob(deps(fake.provider), job)).rejects.toThrow(ProviderError);
      expect(await pendingAmong(redis, mailboxId, ["t1"])).toEqual(new Set(["t1"]));

      await failActionJob(deps(fake.provider), job);
      expect(await pendingAmong(redis, mailboxId, ["t1"])).toEqual(new Set());
      // Still in the inbox at Gmail, so it's back in the inbox here.
      expect(await thread(id)).toMatchObject({ inInbox: true, doneAt: null });
    });

    it("disconnects the mailbox when access was revoked", async () => {
      const fake = fakeProvider({});
      fake.provider.applyActions = async () => {
        throw new ProviderError("auth-revoked", "invalid_grant");
      };
      const id = (await saveThread(saveCtx(), "t1", [meta()]))!;
      await markPending(redis, mailboxId, ["t1"]);
      const result = await runActionJob(deps(fake.provider), { mailboxId, threadId: id, providerThreadId: "t1", fields: ["starred"] });
      expect(result).toBe("disconnected");
      expect((await db().select().from(schema.mailboxes))[0]!.syncState).toBe("disconnected");
      expect(await pendingAmong(redis, mailboxId, ["t1"])).toEqual(new Set());
    });
  });

  describe("sending", () => {
    const input = { mailboxId, to: ["priya@acme.com"], cc: [], subject: "Re: Q3 review", bodyText: "3pm works." };

    it("replies in the conversation, with the headers other mail apps thread by, and reads it back", async () => {
      const fake = fakeProvider({ t1: [meta({ internetMessageId: "a@acme.com" }), meta({ internetMessageId: "b@acme.com" })] });
      const id = (await saveThread(saveCtx(), "t1", [meta({ internetMessageId: "a@acme.com" }), meta({ internetMessageId: "b@acme.com", sentAt: hoursAgo(1) })]))!;

      const result = await sendNow(deps(fake.provider), userId, { ...input, threadId: id });
      expect(fake.calls.sent[0]).toMatchObject({
        from: { name: "Alex", email: ME },
        reply: { providerThreadId: "t1", inReplyTo: "b@acme.com", references: ["a@acme.com", "b@acme.com"] },
      });
      expect(result).toEqual({ threadId: id });
    });

    it("refuses a mailbox or thread of another user, and a disconnected mailbox", async () => {
      const fake = fakeProvider({});
      await expect(sendNow(deps(fake.provider), "0194a0c0-0000-7000-8000-00000000dead", input)).rejects.toEqual(new SendError("not_found"));
      await expect(sendNow(deps(fake.provider), userId, { ...input, threadId: "0194a0c0-0000-7000-8000-00000000beef" })).rejects.toEqual(
        new SendError("not_found"),
      );
      await setMailbox({ syncState: "disconnected" });
      await expect(sendNow(deps(fake.provider), userId, input)).rejects.toEqual(new SendError("reconnect_required"));
      expect(fake.calls.sent).toHaveLength(0);
    });
  });

  describe("send later", () => {
    const input = { mailboxId, to: ["priya@acme.com"], cc: [], subject: "Q3 review", bodyText: "See you at 3." };
    const sendAt = new Date(NOW.getTime() + 3_600_000);
    const row = async (id: string) => (await db().select().from(schema.scheduledSends).where(eq(schema.scheduledSends.id, id)))[0]!;
    const notifications = () => db().select().from(schema.notifications);

    it("keeps only a draft id and a time, and sends the draft when its time comes", async () => {
      const fake = fakeProvider({ "thread-draft-1": [meta({ providerThreadId: "thread-draft-1" })] });
      const { id } = await scheduleSend(deps(fake.provider), userId, { ...input, sendAt });
      expect(await row(id)).toMatchObject({ providerDraftId: "draft-1", sendAt, state: "scheduled", attempts: 0 });

      expect(await runSendJob(deps(fake.provider), { scheduledSendId: id })).toBe("sent");
      expect(fake.calls.sentDrafts).toEqual(["draft-1"]);
      const sent = await row(id);
      expect(sent).toMatchObject({ state: "sent", attempts: 1, lastErrorCode: null });
      expect(sent.threadId).not.toBeNull();
      // Sending again (a duplicate job) does nothing.
      expect(await runSendJob(deps(fake.provider), { scheduledSendId: id })).toBe("skipped");
    });

    it("doesn't send one that was canceled, and leaves its draft alone", async () => {
      const fake = fakeProvider({});
      const { id } = await scheduleSend(deps(fake.provider), userId, { ...input, sendAt });
      expect(await cancelScheduledSend({ db: db() }, "0194a0c0-0000-7000-8000-00000000dead", id)).toBe(false);
      expect(await cancelScheduledSend({ db: db() }, userId, id)).toBe(true);
      expect(await runSendJob(deps(fake.provider), { scheduledSendId: id })).toBe("skipped");
      expect(fake.calls.sentDrafts).toEqual([]);
    });

    it("cancels and tells the user when the draft was deleted", async () => {
      const fake = fakeProvider({});
      const { id } = await scheduleSend(deps(fake.provider), userId, { ...input, sendAt });
      fake.state.missingDrafts.add("draft-1");

      expect(await runSendJob(deps(fake.provider), { scheduledSendId: id })).toBe("canceled");
      expect(await row(id)).toMatchObject({ state: "canceled", lastErrorCode: "not-found" });
      const [note] = await notifications();
      expect(note).toMatchObject({ userId, kind: "send_later_draft_missing", readAt: null });
      expect(await events()).toContainEqual({ type: "notification.created", notificationId: note!.id });
    });

    it("can be canceled between retries, and a final failure is never silent", async () => {
      const fake = fakeProvider({});
      fake.provider.sendDraft = async () => {
        throw new ProviderError("transient", "drafts.send returned 503");
      };
      const { id } = await scheduleSend(deps(fake.provider), userId, { ...input, sendAt });

      await expect(runSendJob(deps(fake.provider), { scheduledSendId: id })).rejects.toThrow(ProviderError);
      expect(await row(id)).toMatchObject({ state: "scheduled", attempts: 1, lastErrorCode: "transient" });

      await failSendJob(deps(fake.provider), { scheduledSendId: id }, "transient");
      expect(await row(id)).toMatchObject({ state: "failed" });
      expect((await notifications()).map((n) => n.kind)).toEqual(["send_later_failed"]);
      // Only once, even if the failure is reported twice.
      await failSendJob(deps(fake.provider), { scheduledSendId: id }, "transient");
      expect(await notifications()).toHaveLength(1);
    });

    it("finds overdue sends whose job may have been lost", async () => {
      const fake = fakeProvider({});
      const { id } = await scheduleSend(deps(fake.provider), userId, { ...input, sendAt });
      expect(await overdueSends({ db: db() }, NOW)).toEqual([]);
      expect(await overdueSends({ db: db() }, new Date(sendAt.getTime() + 60_000))).toEqual([id]);
    });
  });

  describe("polling and push", () => {
    it("polls every mailbox with a cursor, except disconnected ones", async () => {
      for (const syncState of ["synced", "error", "syncing"] as const) {
        await setMailbox({ syncState });
        expect(await mailboxesToPoll(db())).toEqual([mailboxId]);
      }
      await setMailbox({ syncState: "disconnected" });
      expect(await mailboxesToPoll(db())).toEqual([]);
      await setMailbox({ syncState: "syncing", historyCursor: null });
      expect(await mailboxesToPoll(db())).toEqual([]);
    });

    it("renews watches that are missing or end within two days, keeping sync's cursor", async () => {
      const fake = fakeProvider({});
      expect(await renewWatches(deps(fake.provider), { gmailTopic: "projects/p/topics/t" })).toEqual({ renewed: 1, failed: 0 });
      const [after] = await db().select().from(schema.mailboxes);
      expect(after!.watchExpiresAt).not.toBeNull();
      expect(after!.historyCursor).toBe("history-1");

      await setMailbox({ watchExpiresAt: new Date(NOW.getTime() + 5 * 86_400_000) });
      expect(await renewWatches(deps(fake.provider), { gmailTopic: "projects/p/topics/t" })).toEqual({ renewed: 0, failed: 0 });
    });

    it("leaves a provider without push set up to the poll", async () => {
      const fake = fakeProvider({});
      expect(await renewWatches(deps(fake.provider), { webhookBaseUrl: "https://api.example" })).toEqual({ renewed: 0, failed: 0 });
    });

    describe("Outlook subscriptions", () => {
      const push = { webhookBaseUrl: "https://api.example/" };
      /** A Graph-like watch: a new subscription, or a renewal of the one named. */
      function graphLike() {
        const targets: (WatchTarget & { current?: string })[] = [];
        let next = 1;
        const provider = {
          ...fakeProvider({}).provider,
          provider: "outlook",
          async watch(_ctx: unknown, target: WatchTarget, current?: { watchId?: string }) {
            targets.push({ ...target, current: current?.watchId });
            const expiresAt = new Date(NOW.getTime() + 7 * 86_400_000);
            return current?.watchId ? { watchId: current.watchId, expiresAt, renewed: true } : { watchId: `sub-${next++}`, expiresAt };
          },
        } as MailProvider;
        return { provider, targets };
      }
      const clientStateOf = (t: WatchTarget | undefined) => (t?.kind === "webhook" ? t.clientState : "");

      beforeEach(() => setMailbox({ provider: "outlook", providerAccountId: "oid-1" }));

      it("subscribes with a fresh clientState and keeps only its hash", async () => {
        const graph = graphLike();
        expect(await renewWatches(deps(graph.provider), push)).toEqual({ renewed: 1, failed: 0 });
        expect(graph.targets[0]).toMatchObject({
          kind: "webhook",
          notificationUrl: "https://api.example/v1/webhooks/graph",
          lifecycleUrl: "https://api.example/v1/webhooks/graph/lifecycle",
        });
        const secret = clientStateOf(graph.targets[0]);
        expect(secret.length).toBeGreaterThanOrEqual(32);
        const [row] = await db().select().from(schema.mailboxes);
        expect(row).toMatchObject({ watchId: "sub-1", watchSecretHash: sha256(secret) });

        expect(await graphNotificationMailbox(db(), "sub-1", secret)).toBe(mailboxId);
        expect(await graphNotificationMailbox(db(), "sub-1", "guess")).toBeUndefined();
        expect(await graphNotificationMailbox(db(), "sub-2", secret)).toBeUndefined();
        expect(await graphNotificationMailbox(db(), "sub-1", undefined)).toBeUndefined();
        await setMailbox({ syncState: "disconnected" });
        expect(await graphNotificationMailbox(db(), "sub-1", secret)).toBeUndefined();
      });

      it("renews the same subscription and keeps its clientState", async () => {
        const graph = graphLike();
        await renewWatches(deps(graph.provider), push);
        const secret = clientStateOf(graph.targets[0]);
        await setMailbox({ watchExpiresAt: new Date(NOW.getTime() + 86_400_000) });
        expect(await renewWatches(deps(graph.provider), push)).toEqual({ renewed: 1, failed: 0 });
        expect(graph.targets[1]!.current).toBe("sub-1");
        expect(await graphNotificationMailbox(db(), "sub-1", secret)).toBe(mailboxId);
      });

      it("handles lifecycle events: renew, subscribe again, or sync", async () => {
        const graph = graphLike();
        await renewWatches(deps(graph.provider), push);
        expect(await onGraphLifecycle(deps(graph.provider), mailboxId, "missed", push)).toBe("sync");
        expect(await onGraphLifecycle(deps(graph.provider), mailboxId, "reauthorizationRequired", push)).toBe("renewed");
        expect(graph.targets.at(-1)!.current).toBe("sub-1");
        expect(await onGraphLifecycle(deps(graph.provider), mailboxId, "subscriptionRemoved", push)).toBe("resubscribed");
        expect(graph.targets.at(-1)!.current).toBeUndefined();
        const [row] = await db().select().from(schema.mailboxes);
        expect(row!.watchId).toBe("sub-2");
        expect(await graphNotificationMailbox(db(), "sub-2", clientStateOf(graph.targets.at(-1)))).toBe(mailboxId);
        expect(await onGraphLifecycle(deps(graph.provider), mailboxId, "somethingNew", push)).toBe("ignored");
      });
    });
  });
});
