import { schema } from "@clearbox/db";
import { sealActionItem } from "@clearbox/db/sealed";
import { saveThread, tokenColumns } from "@clearbox/mail";
import { ProviderError, type MailProvider, type ProviderMessageMeta } from "@clearbox/providers";
import type { Thread } from "@clearbox/shared";
import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/sessions";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";
const ME = "alex@acme.com";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

let n = 0;
function meta(over: Partial<ProviderMessageMeta> = {}): ProviderMessageMeta {
  n++;
  return {
    providerMessageId: `m${n}`,
    providerThreadId: "t1",
    subject: "Q3 review",
    snippet: "Can we move the review to 3pm?",
    from: { name: "Priya Shah", email: "priya@partner.com" },
    to: [{ email: ME }],
    cc: [],
    sentAt: hoursAgo(2),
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

function fakeGmail() {
  const state = { searchResult: [] as string[], bodies: {} as Record<string, string>, bodyError: null as ProviderError | null, bodyCalls: 0 };
  const provider = {
    provider: "gmail",
    requiredScopes: [],
    async search() {
      return state.searchResult;
    },
    async getBodies(_ctx: unknown, ids: string[]) {
      state.bodyCalls++;
      if (state.bodyError) throw state.bodyError;
      return ids.map((providerMessageId) => ({ providerMessageId, text: state.bodies[providerMessageId] ?? "" }));
    },
  } as unknown as MailProvider;
  return { provider, state };
}

describe.skipIf(!hasServices)("threads (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const gmail = fakeGmail();
  let userId: string;
  let mailboxId: string;
  let session: { cookie: string; csrf: string };

  beforeAll(async () => {
    t = await createTestApp({}, undefined, { mailProviders: { gmail: gmail.provider } });
  });
  afterAll(() => t?.close());

  async function save(providerThreadId: string, messages: ProviderMessageMeta[]) {
    return (await saveThread(
      { db: t.db, contentKeys: t.config.contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: new Date() },
      providerThreadId,
      messages.map((m) => ({ ...m, providerThreadId })),
    ))!;
  }

  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    t.queued.actions.length = 0;
    Object.assign(gmail.state, { searchResult: [], bodies: {}, bodyError: null, bodyCalls: 0 });
    const [user] = await t.db.insert(schema.users).values({ email: ME, emailVerified: true }).returning();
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
      ...tokenColumns(t.config.tokenKeys, mailboxId, {
        accessToken: "a",
        refreshToken: "r",
        expiresAt: new Date(Date.now() + 3_600_000),
        scopes: [],
      }),
    });
    const s = await createSession(t.db, t.config.sessionSecrets, userId);
    session = { cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken };
  });

  const get = (url: string) => t.app.inject({ method: "GET", url, headers: { cookie: session.cookie } });
  const send = (method: "PATCH" | "POST", url: string, payload: object) =>
    t.app.inject({ method, url, payload, headers: { cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf } });

  it("lists the newest threads first with decrypted subjects and paging", async () => {
    await save("a", [meta({ subject: "Oldest", sentAt: hoursAgo(30) })]);
    await save("b", [meta({ subject: "Middle", sentAt: hoursAgo(20) })]);
    await save("c", [meta({ subject: "Newest", sentAt: hoursAgo(10) })]);

    const first = await get("/v1/threads?limit=2");
    expect(first.statusCode).toBe(200);
    const page1 = first.json() as { threads: Thread[]; nextCursor: string };
    expect(page1.threads.map((x) => x.subject)).toEqual(["Newest", "Middle"]);
    expect(page1.threads[0]).toMatchObject({
      accountId: mailboxId,
      snippet: "Can we move the review to 3pm?",
      status: "needs_reply",
      unread: true,
      labelIds: [],
      messages: [expect.objectContaining({ from: { name: "Priya Shah", email: "priya@partner.com" }, bodyText: "" })],
    });

    const second = (await get(`/v1/threads?limit=2&cursor=${page1.nextCursor}`)).json();
    expect(second.threads.map((x: Thread) => x.subject)).toEqual(["Oldest"]);
    expect(second.nextCursor).toBeNull();
    expect((await get("/v1/threads?cursor=nonsense")).statusCode).toBe(400);
  });

  it("filters like the inbox: spam and done hidden, sender, unread and status", async () => {
    await save("spam", [meta({ subject: "Win", isSpam: true, labels: ["SPAM"] })]);
    await save("news", [meta({ subject: "Weekly digest", from: { name: "Digest", email: "news@letters.com" }, listUnsubscribe: { mailto: "x@letters.com", oneClick: false } })]);
    const done = await save("done", [meta({ subject: "Finished" })]);
    await send("PATCH", "/v1/threads", { ids: [done], patch: { status: "done" } });

    const all = (await get("/v1/threads")).json().threads as Thread[];
    expect(all.map((x) => x.subject)).toEqual(["Weekly digest"]);
    expect((await get("/v1/threads?type=spam")).json().threads[0].subject).toBe("Win");
    expect((await get("/v1/threads?status=done")).json().threads[0].subject).toBe("Finished");
    // Searching by sender looks through done mail too.
    const byFrom = (await get("/v1/threads?from=priya")).json().threads as Thread[];
    expect(byFrom.map((x) => x.subject)).toEqual(["Finished"]);
    expect((await get("/v1/threads?from=%25")).json().threads).toEqual([]);
    expect((await get("/v1/threads?status=bogus")).statusCode).toBe(400);
  });

  it("searches through Gmail and shows the synced threads it found", async () => {
    await save("hit", [meta({ subject: "Budget" })]);
    await save("miss", [meta({ subject: "Lunch" })]);
    gmail.state.searchResult = ["hit", "not-synced"];
    const res = (await get("/v1/threads?q=budget")).json().threads as Thread[];
    expect(res.map((x) => x.subject)).toEqual(["Budget"]);
  });

  it("counts by status, type and account", async () => {
    await save("a", [meta()]);
    await save("b", [meta({ subject: "Win", isSpam: true })]);
    const counts = (await get("/v1/threads/counts")).json();
    expect(counts).toMatchObject({ total: 1, unread: 1, byStatus: { needs_reply: 1 }, byType: { spam: 1 }, byAccount: { [mailboxId]: 1 } });
  });

  it("opens a thread with bodies from Gmail, cached and never stored", async () => {
    const id = await save("a", [meta({ providerMessageId: "gm-1" })]);
    gmail.state.bodies = { "gm-1": "Hi Alex,\n\nCan we move the review to 3pm?\n\nPriya" };
    const thread = (await get(`/v1/threads/${id}`)).json() as Thread;
    expect(thread.messages[0]!.bodyText).toContain("Hi Alex");
    await get(`/v1/threads/${id}`);
    expect(gmail.state.bodyCalls).toBe(1);

    const stored = JSON.stringify(await t.db.select().from(schema.messages));
    expect(stored).not.toContain("Hi Alex");
  });

  it("falls back to previews when Gmail can't be reached, and disconnects on revoked access", async () => {
    const id = await save("a", [meta()]);
    gmail.state.bodyError = new ProviderError("auth-revoked", "messages.get returned 401");
    const thread = (await get(`/v1/threads/${id}`)).json() as Thread;
    expect(thread.messages[0]!.bodyText).toBe("Can we move the review to 3pm?");
    const [mailbox] = await t.db.select().from(schema.mailboxes);
    expect(mailbox!.syncState).toBe("disconnected");
  });

  it("applies edits that later syncs keep, and undoes them exactly", async () => {
    const id = await save("a", [meta({ sentAt: hoursAgo(5) })]);
    const res = await send("PATCH", "/v1/threads", { ids: [id], patch: { status: "done", priorityLevel: "high", unread: false } });
    expect(res.json()).toEqual([expect.objectContaining({ id, status: "done", unread: false, priority: { level: "high", score: 85, reasons: ["Set by you"] } })]);

    // Gmail is told: done archives, and the thread is held from sync until that lands.
    const job = { mailboxId, threadId: id, providerThreadId: "a" };
    expect(t.queued.actions).toEqual([{ ...job, fields: ["unread", "inbox"] }]);
    expect(await t.redis.get(`cb:pending:${mailboxId}:a`)).toBe("1");
    expect((await t.db.select().from(schema.threads))[0]).toMatchObject({ inInbox: false });

    // A re-sync once Gmail has archived it keeps the user's choices.
    await save("a", [meta({ sentAt: hoursAgo(5), providerMessageId: "m-same", inInbox: false, isRead: true, labels: [] })]);
    const [c] = await t.db.select().from(schema.classifications).where(eq(schema.classifications.threadId, id));
    expect(c).toMatchObject({ status: "done", priorityLevel: "high" });

    const undo = await send("POST", "/v1/threads/restore", { ids: [id] });
    expect(undo.json()).toEqual({ restored: [id] });
    const [after] = await t.db.select().from(schema.classifications).where(eq(schema.classifications.threadId, id));
    expect(after).toMatchObject({ status: "needs_reply", userLockedPriority: false, statusOverride: null });
    expect((await t.db.select().from(schema.threads))[0]).toMatchObject({ unread: true, doneAt: null, inInbox: true });
    // Undo puts Gmail back too.
    expect(t.queued.actions.at(-1)).toEqual({ ...job, fields: ["unread", "inbox"] });
  });

  it("reports spam to Gmail and brings a thread back from spam into the inbox", async () => {
    const id = await save("a", [meta()]);
    await send("PATCH", "/v1/threads", { ids: [id], patch: { type: "spam" } });
    expect((await t.db.select().from(schema.threads))[0]).toMatchObject({ providerSpam: true, inInbox: false });
    // A status change leaves it in spam.
    await send("PATCH", "/v1/threads", { ids: [id], patch: { status: "fyi", starred: true } });
    expect((await t.db.select().from(schema.threads))[0]).toMatchObject({ providerSpam: true, inInbox: false });
    await send("PATCH", "/v1/threads", { ids: [id], patch: { type: "task" } });
    expect((await t.db.select().from(schema.threads))[0]).toMatchObject({ providerSpam: false, inInbox: true });
    expect(t.queued.actions.map((a) => a.fields)).toEqual([["spam"], ["starred"], ["spam"]]);
    // Nothing to tell Gmail when nothing it knows about changed.
    await send("PATCH", "/v1/threads", { ids: [id], patch: { priorityLevel: "low" } });
    expect(t.queued.actions).toHaveLength(3);
  });

  it("snoozes with a note, and won't touch another user's threads", async () => {
    const id = await save("a", [meta()]);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const res = await send("PATCH", "/v1/threads", { ids: [id], patch: { status: "reminder", snoozedUntil: until, reminderNote: "After the board call" } });
    expect(res.json()[0]).toMatchObject({ status: "reminder", snoozedUntil: until, reminderNote: "After the board call" });

    const [other] = await t.db.insert(schema.users).values({ email: "sam@acme.com" }).returning();
    const s = await createSession(t.db, t.config.sessionSecrets, other!.id);
    const foreign = await t.app.inject({
      method: "PATCH",
      url: "/v1/threads",
      payload: { ids: [id], patch: { starred: true } },
      headers: { cookie: `cb_session=${s.cookieValue}`, origin: ORIGIN, "x-csrf-token": s.csrfToken },
    });
    expect(foreign.json()).toEqual([]);
    expect((await t.app.inject({ method: "GET", url: `/v1/threads/${id}`, headers: { cookie: `cb_session=${s.cookieValue}` } })).statusCode).toBe(404);
    expect((await t.db.select().from(schema.threads))[0]!.starred).toBe(false);
    expect((await send("PATCH", "/v1/threads", { ids: [id], patch: { bogus: 1 } })).statusCode).toBe(400);
  });

  it("serves the classifier's action items and doubt, and lets items be checked off", async () => {
    const id = await save("t1", [meta()]);
    await t.db.update(schema.classifications).set({ unsure: true, confidence: 0.45 }).where(eq(schema.classifications.threadId, id));
    const itemId = uuidv7();
    const [item] = await t.db
      .insert(schema.actionItems)
      .values({
        id: itemId,
        userId,
        threadId: id,
        ...sealActionItem(t.config.contentKeys, itemId, "Confirm the new time"),
        dueAt: new Date("2027-01-04T10:00:00Z"),
        source: "ai",
      })
      .returning();

    const thread = (await get(`/v1/threads/${id}`)).json() as Thread;
    expect(thread.insights).toEqual({
      actionItems: [{ id: item!.id, text: "Confirm the new time", done: false, dueAt: "2027-01-04T10:00:00.000Z" }],
      categoryConfidence: 0.45,
      unsure: true,
    });

    const done = await send("PATCH", `/v1/threads/${id}/action-items/${item!.id}`, { done: true });
    expect(done.statusCode).toBe(204);
    expect(((await get("/v1/threads")).json().threads as Thread[])[0]!.insights!.actionItems[0]!.done).toBe(true);
    expect((await send("PATCH", `/v1/threads/${id}/action-items/${uuidv7()}`, { done: true })).statusCode).toBe(404);
    expect((await send("PATCH", `/v1/threads/${id}/action-items/${item!.id}`, { done: "yes" })).statusCode).toBe(400);
  });

  it("applies a correction, keeps it for this user's classifier, and stops asking", async () => {
    const id = await save("t1", [meta({ from: { name: "Priya", email: "priya@Partner.com" } }), meta({ from: { email: ME }, to: [{ email: "priya@partner.com" }], sentByUser: true, sentAt: hoursAgo(1) })]);
    await t.db.update(schema.classifications).set({ type: "newsletter", unsure: true, confidence: 0.4, source: "ai" }).where(eq(schema.classifications.threadId, id));

    const res = await send("POST", `/v1/threads/${id}/correction`, { from: { kind: "type", value: "newsletter" }, to: { kind: "type", value: "task" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id, type: "task", insights: { unsure: false, categoryConfidence: 1 } });

    const [c] = await t.db.select().from(schema.classifications).where(eq(schema.classifications.threadId, id));
    expect(c).toMatchObject({ type: "task", userLockedType: true, source: "user", unsure: false });
    const feedback = await t.db.select().from(schema.aiFeedback);
    const fromPriya = (await t.db.select().from(schema.messages).where(eq(schema.messages.threadId, id))).find((m) => !m.isFromMe)!;
    // About the person who wrote in, by domain only; the subject stays on the message.
    expect(feedback).toEqual([
      expect.objectContaining({ userId, mailboxId, messageId: fromPriya.id, senderDomain: "partner.com", field: "type", fromValue: "newsletter", toValue: "task" }),
    ]);

    const status = await send("POST", `/v1/threads/${id}/correction`, { from: { kind: "status", value: "waiting" }, to: { kind: "status", value: "fyi" } });
    expect(status.json()).toMatchObject({ status: "fyi" });
    expect(await t.db.select().from(schema.aiFeedback)).toHaveLength(2);
  });

  it("rejects a malformed correction or one for a thread that isn't the user's", async () => {
    const id = await save("t1", [meta()]);
    expect((await send("POST", `/v1/threads/${id}/correction`, { from: { kind: "type", value: "task" }, to: { kind: "status", value: "fyi" } })).statusCode).toBe(400);
    expect((await send("POST", `/v1/threads/${id}/correction`, { from: { kind: "type", value: "task" }, to: { kind: "type", value: "bogus" } })).statusCode).toBe(400);
    expect((await send("POST", `/v1/threads/${uuidv7()}/correction`, { from: { kind: "type", value: null }, to: { kind: "type", value: "task" } })).statusCode).toBe(404);
    expect(await t.db.select().from(schema.aiFeedback)).toHaveLength(0);
  });
});
