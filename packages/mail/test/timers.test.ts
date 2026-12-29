import { createDb, schema } from "@clearbox/db";
import { resetTestDatabase } from "@clearbox/db/testing";
import { parseKeyRing } from "@clearbox/shared/crypto";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelFollowUp,
  eventStreamKey,
  fireDueTimers,
  listFollowUps,
  recheckThreads,
  saveThread,
  sendNow,
  setFollowUp,
  tokenColumns,
} from "../src";
import { fakeProvider } from "./fake-provider";
import { hoursAgo, ME, meta, mine, NOW } from "./meta";

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
const ring = () => parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe.skipIf(!url)("timers (integration)", () => {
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
          expiresAt: new Date(Date.now() + HOUR),
          scopes: ["gmail.modify"],
        }),
      });
  });

  const saveCtx = (now = NOW) => ({ db: db(), contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now });
  const classification = async (threadId: string) =>
    (await db().select().from(schema.classifications).where(eq(schema.classifications.threadId, threadId)))[0]!;
  const notifications = async () => (await db().select().from(schema.notifications)).map((n) => ({ kind: n.kind, threadId: n.threadId }));
  const events = async () => (await redis.xrange(eventStreamKey(userId), "-", "+")).map(([, f]) => JSON.parse(f[1]!));
  const fire = (now: Date) => fireDueTimers({ db: db(), redis }, now);

  /** What the API does for a snooze: the thread's time, and Reminder set by the user. */
  async function snooze(threadId: string, until: Date) {
    await db().update(schema.threads).set({ snoozedUntil: until }).where(eq(schema.threads.id, threadId));
    await db()
      .update(schema.classifications)
      .set({ status: "reminder", statusOverride: "reminder", statusOverrideAt: NOW })
      .where(eq(schema.classifications.threadId, threadId));
    await recheckThreads(db(), [threadId], NOW);
  }

  describe("snooze", () => {
    it("brings the thread back when the snooze ends, and says so once", async () => {
      const id = (await saveThread(saveCtx(), "t1", [meta()]))!;
      const until = at(HOUR);
      await snooze(id, until);
      expect(await classification(id)).toMatchObject({ status: "reminder", nextCheckAt: until });

      expect(await fire(at(HOUR - 1))).toEqual({ woken: 0, followUpsDue: 0, statusesChanged: 0 });
      expect(await fire(until)).toEqual({ woken: 1, followUpsDue: 0, statusesChanged: 1 });
      expect(await classification(id)).toMatchObject({ status: "needs_reply", statusOverride: null, nextCheckAt: null });
      expect((await db().select().from(schema.threads))[0]!.snoozedUntil).toBeNull();
      expect(await notifications()).toEqual([{ kind: "snooze_wake", threadId: id }]);
      expect(await events()).toContainEqual({ type: "threads.changed", threadIds: [id], removedIds: [] });

      // A second sweep, or two at once, changes nothing more.
      await Promise.all([fire(at(2 * HOUR)), fire(at(2 * HOUR))]);
      expect(await notifications()).toHaveLength(1);
    });

    it("keeps a status set before the snooze that the snooze didn't replace", async () => {
      const id = (await saveThread(saveCtx(), "t1", [meta()]))!;
      await db().update(schema.threads).set({ snoozedUntil: at(HOUR) }).where(eq(schema.threads.id, id));
      await db()
        .update(schema.classifications)
        .set({ statusOverride: "fyi", statusOverrideAt: NOW })
        .where(eq(schema.classifications.threadId, id));
      await recheckThreads(db(), [id], NOW);
      expect(await classification(id)).toMatchObject({ status: "reminder" });
      await fire(at(HOUR));
      expect(await classification(id)).toMatchObject({ status: "fyi", statusOverride: "fyi" });
    });
  });

  describe("follow-ups", () => {
    it("falls due when no reply came, tells the user once, and lists it", async () => {
      const id = (await saveThread(saveCtx(), "t1", [meta({ sentAt: hoursAgo(5) }), mine({ snippet: "Thanks!" })]))!;
      // Say the model read "Thanks!" as expecting nothing: only the reminder the user asks for makes it a wait.
      await db().update(schema.classifications).set({ responseExpectation: "none" }).where(eq(schema.classifications.threadId, id));
      await recheckThreads(db(), [id], NOW);
      expect(await classification(id)).toMatchObject({ status: "fyi", nextCheckAt: null });

      const set = (await setFollowUp(db(), userId, id, 2, NOW))!;
      expect(set.row).toMatchObject({ state: "pending", waitingOn: { name: "priya@acme.com", email: "priya@acme.com" } });
      await recheckThreads(db(), [id], NOW);
      expect(await classification(id)).toMatchObject({ status: "waiting", nextCheckAt: at(2 * DAY + 1) });

      expect(await fire(at(2 * DAY + 60_000))).toEqual({ woken: 0, followUpsDue: 1, statusesChanged: 1 });
      expect(await classification(id)).toMatchObject({ status: "follow_up_due", nextCheckAt: null });
      expect(await notifications()).toEqual([{ kind: "follow_up_due", threadId: id }]);
      await fire(at(3 * DAY));
      expect(await notifications()).toHaveLength(1);

      expect(await listFollowUps(db(), userId, at(3 * DAY))).toEqual([
        expect.objectContaining({ threadId: id, accountId: mailboxId, state: "due", dueAt: at(2 * DAY).toISOString() }),
      ]);
    });

    it("is resolved by a reply, and then never falls due", async () => {
      const id = (await saveThread(saveCtx(), "t1", [meta({ sentAt: hoursAgo(5) }), mine()]))!;
      await setFollowUp(db(), userId, id, 1, NOW);
      const reply = meta({ providerMessageId: "reply", sentAt: at(HOUR) });
      await saveThread(saveCtx(at(HOUR)), "t1", [meta({ providerMessageId: "m-a", sentAt: hoursAgo(5) }), mine({ providerMessageId: "m-b" }), reply]);

      expect((await db().select().from(schema.followUps))[0]).toMatchObject({ state: "resolved", resolvedAt: at(HOUR) });
      expect(await classification(id)).toMatchObject({ status: "needs_reply" });
      expect(await fire(at(2 * DAY))).toMatchObject({ followUpsDue: 0 });
      expect(await notifications()).toEqual([]);
    });

    it("replaces the open one when set again, and can be canceled only by its owner", async () => {
      const id = (await saveThread(saveCtx(), "t1", [meta({ sentAt: hoursAgo(5) }), mine()]))!;
      const first = (await setFollowUp(db(), userId, id, 1, NOW))!;
      const second = (await setFollowUp(db(), userId, id, 5, NOW))!;
      expect(second.row.id).toBe(first.row.id);
      expect(second.row.dueAt).toEqual(at(5 * DAY));
      expect(await setFollowUp(db(), "0194a0c0-0000-7000-8000-00000000dead", id, 1, NOW)).toBeNull();

      expect(await cancelFollowUp(db(), "0194a0c0-0000-7000-8000-00000000dead", first.row.id)).toBeNull();
      expect(await cancelFollowUp(db(), userId, first.row.id)).toBe(id);
      expect(await db().select().from(schema.followUps)).toEqual([]);
    });

    it("is set by a send that asked for one", async () => {
      const fake = fakeProvider({ "new-1": [meta({ providerThreadId: "new-1", sentAt: hoursAgo(5) }), mine({ providerThreadId: "new-1" })] });
      const deps = { db: db(), redis, providers: { gmail: fake.provider }, tokenKeys, contentKeys, now: () => NOW };
      const { threadId } = await sendNow(deps, userId, {
        mailboxId,
        to: ["priya@acme.com"],
        cc: [],
        subject: "Q3 deck",
        bodyText: "Here it is.",
        remindAfterDays: 3,
      });
      expect((await db().select().from(schema.followUps))[0]).toMatchObject({ threadId, state: "pending", dueAt: at(3 * DAY) });
      expect(await classification(threadId!)).toMatchObject({ status: "waiting", nextCheckAt: at(3 * DAY + 1) });
    });
  });

  it("turns a long wait into Follow-up due without a notification", async () => {
    const id = (await saveThread(saveCtx(), "t1", [meta({ sentAt: hoursAgo(5) }), mine({ snippet: "Could you send the numbers?" })]))!;
    const due = hoursAgo(2).getTime() + 3 * DAY;
    expect(await classification(id)).toMatchObject({ status: "waiting", nextCheckAt: new Date(due + 1) });
    await fire(new Date(due + 1));
    expect(await classification(id)).toMatchObject({ status: "follow_up_due" });
    expect(await notifications()).toEqual([]);
  });

  it("fires what came due while no worker was running, from a fresh connection", async () => {
    const id = (await saveThread(saveCtx(), "t1", [meta()]))!;
    await snooze(id, at(HOUR));
    // A restart: new connections, no in-memory state, a day late.
    await handle.close();
    handle = createDb(url!, { max: 3 });
    expect(await fire(at(DAY))).toMatchObject({ woken: 1 });
    expect(await classification(id)).toMatchObject({ status: "needs_reply" });
  });
});
