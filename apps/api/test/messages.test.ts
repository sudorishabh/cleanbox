import { schema } from "@clearbox/db";
import { notify, saveThread, tokenColumns } from "@clearbox/mail";
import { ProviderError, type MailProvider, type OutgoingMime, type ProviderMessageMeta } from "@clearbox/providers";
import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/sessions";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";
const ME = "alex@acme.com";

const meta = (over: Partial<ProviderMessageMeta> = {}): ProviderMessageMeta => ({
  providerMessageId: "m1",
  providerThreadId: "t1",
  internetMessageId: "first@partner.com",
  subject: "Q3 review",
  snippet: "Can we move the review to 3pm?",
  from: { name: "Priya Shah", email: "priya@partner.com" },
  to: [{ email: ME }],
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
  ...over,
});

function fakeGmail() {
  const state = { sent: [] as OutgoingMime[], drafts: [] as OutgoingMime[], sendError: null as ProviderError | null };
  const provider = {
    provider: "gmail",
    requiredScopes: [],
    async send(_ctx: unknown, mail: OutgoingMime) {
      if (state.sendError) throw state.sendError;
      state.sent.push(mail);
      return { providerMessageId: "sent-1", providerThreadId: mail.reply?.providerThreadId ?? "new-1" };
    },
    async createDraft(_ctx: unknown, mail: OutgoingMime) {
      state.drafts.push(mail);
      return { providerDraftId: `draft-${state.drafts.length}` };
    },
    async getThread(_ctx: unknown, id: string) {
      const reply = meta({ providerMessageId: "sent-1", providerThreadId: id, from: { email: ME }, sentByUser: true, labels: ["SENT"], inInbox: false });
      return id === "t1" ? [meta(), reply] : [reply];
    },
  } as unknown as MailProvider;
  return { provider, state };
}

describe.skipIf(!hasServices)("messages and notifications (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const gmail = fakeGmail();
  let userId: string;
  let mailboxId: string;
  let session: { cookie: string; csrf: string };

  beforeAll(async () => {
    t = await createTestApp({}, undefined, { mailProviders: { gmail: gmail.provider } });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    t.queued.sends.length = 0;
    Object.assign(gmail.state, { sent: [], drafts: [], sendError: null });
    const [user] = await t.db.insert(schema.users).values({ email: ME, emailVerified: true }).returning();
    userId = user!.id;
    mailboxId = uuidv7();
    await t.db.insert(schema.mailboxes).values({
      id: mailboxId,
      userId,
      provider: "gmail",
      providerAccountId: "g-1",
      email: ME,
      displayName: "Alex Kim",
      color: "blue",
      syncState: "synced",
      ...tokenColumns(t.config.tokenKeys, mailboxId, { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }),
    });
    const s = await createSession(t.db, t.config.sessionSecrets, userId);
    session = { cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken };
  });

  const headers = () => ({ cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf });
  const post = (url: string, payload: object) => t.app.inject({ method: "POST", url, payload, headers: headers() });
  const get = (url: string) => t.app.inject({ method: "GET", url, headers: { cookie: session.cookie } });
  const email = (over: object = {}) => ({ accountId: mailboxId, to: ["priya@partner.com"], subject: "Re: Q3 review", bodyText: "3pm works.", ...over });

  it("replies in the conversation and shows the reply in it", async () => {
    const threadId = (await saveThread(
      { db: t.db, contentKeys: t.config.contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: new Date() },
      "t1",
      [meta()],
    ))!;
    const res = await post("/v1/messages", email({ threadId }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ threadId });
    expect(gmail.state.sent[0]).toMatchObject({ from: { name: "Alex Kim", email: ME }, reply: { providerThreadId: "t1", inReplyTo: "first@partner.com" } });
    const [thread] = await t.db.select().from(schema.threads).where(eq(schema.threads.id, threadId));
    expect(thread).toMatchObject({ messageCount: 2, lastMessageFromMe: true });
  });

  it("says what went wrong without repeating the message", async () => {
    expect((await post("/v1/messages", email({ to: ["not an address"] }))).statusCode).toBe(400);
    expect((await post("/v1/messages", email({ accountId: uuidv7() }))).statusCode).toBe(404);

    gmail.state.sendError = new ProviderError("transient", "messages.send returned 503");
    const failed = await post("/v1/messages", email());
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain("3pm works");

    gmail.state.sendError = new ProviderError("auth-revoked", "invalid_grant");
    expect((await post("/v1/messages", email())).json().error.code).toBe("reconnect_required");
    expect((await t.db.select().from(schema.mailboxes))[0]!.syncState).toBe("disconnected");
  });

  it("schedules a send as a draft, lists it, and cancels it leaving the draft", async () => {
    const at = new Date(Date.now() + 3_600_000);
    expect((await post("/v1/messages", email({ scheduledFor: new Date(Date.now() + 5_000).toISOString() }))).statusCode).toBe(400);

    const res = await post("/v1/messages", email({ scheduledFor: at.toISOString(), remindAfterDays: 3 }));
    expect(res.statusCode).toBe(201);
    const { id, scheduledFor } = res.json();
    expect(new Date(scheduledFor)).toEqual(at);
    expect(gmail.state.drafts).toHaveLength(1);
    expect(gmail.state.sent).toHaveLength(0);
    expect(t.queued.sends).toEqual([{ job: { scheduledSendId: id }, sendAt: at, attempts: 5 }]);
    const [row] = await t.db.select().from(schema.scheduledSends);
    expect(row).toMatchObject({ providerDraftId: "draft-1", state: "scheduled", remindAfterDays: 3 });

    expect((await get("/v1/messages/scheduled")).json()).toEqual([
      { id, accountId: mailboxId, threadId: null, sendAt: at.toISOString(), state: "scheduled" },
    ]);
    const del = (sid: string) => t.app.inject({ method: "DELETE", url: `/v1/messages/scheduled/${sid}`, headers: headers() });
    expect((await del(id)).statusCode).toBe(204);
    expect((await del(id)).statusCode).toBe(409);
    expect((await del(uuidv7())).statusCode).toBe(404);
    expect((await get("/v1/messages/scheduled")).json()).toEqual([]);
  });

  it("lists notifications newest first and marks only the user's own as read", async () => {
    const first = await notify({ db: t.db }, userId, "send_later_failed");
    const second = await notify({ db: t.db }, userId, "send_later_draft_missing");
    const list = (await get("/v1/notifications")).json();
    expect(list.unreadCount).toBe(2);
    expect(list.notifications.map((n: { id: string }) => n.id)).toEqual([second, first]);
    expect(list.notifications[0]).toMatchObject({ kind: "send_later_draft_missing", threadId: null, readAt: null });

    const [other] = await t.db.insert(schema.users).values({ email: "sam@acme.com" }).returning();
    const theirs = await notify({ db: t.db }, other!.id, "send_later_failed");
    expect((await post("/v1/notifications/read", { ids: [first, theirs] })).json()).toEqual({ read: [first] });
    expect((await get("/v1/notifications")).json().unreadCount).toBe(1);
  });

  describe("follow-ups", () => {
    const saveCtx = () => ({ db: t.db, contentKeys: t.config.contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: new Date() });
    const del = (id: string) => t.app.inject({ method: "DELETE", url: `/v1/follow-ups/${id}`, headers: headers() });

    it("sets the reminder asked for at sending, links it to the thread and lists it", async () => {
      const threadId = (await saveThread(saveCtx(), "t1", [meta()]))!;
      expect((await post("/v1/messages", email({ threadId, remindAfterDays: 2 }))).statusCode).toBe(200);

      const [listed] = (await get("/v1/follow-ups")).json();
      expect(listed).toMatchObject({ threadId, accountId: mailboxId, state: "pending", waitingOn: { email: "priya@partner.com" } });
      expect(Date.parse(listed.dueAt) - Date.parse(listed.createdAt)).toBe(2 * 86_400_000);
      // The fake provider has no bodies, so the list stands in for the reading pane.
      const thread = (await get("/v1/threads")).json().threads.find((i: { id: string }) => i.id === threadId);
      expect(thread).toMatchObject({ status: "waiting", followUpId: listed.id });

      expect((await del(listed.id)).statusCode).toBe(204);
      expect((await get("/v1/follow-ups")).json()).toEqual([]);
      expect((await del(listed.id)).statusCode).toBe(404);
    });

    it("sets one by hand on the user's own threads only", async () => {
      const threadId = (await saveThread(saveCtx(), "t1", [meta(), meta({ providerMessageId: "m2", from: { email: ME }, sentByUser: true })]))!;
      const res = await post("/v1/follow-ups", { threadId, days: 3 });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ threadId, state: "pending" });
      expect((await post("/v1/follow-ups", { threadId: uuidv7(), days: 3 })).statusCode).toBe(404);
      expect((await post("/v1/follow-ups", { threadId, days: 0 })).statusCode).toBe(400);
    });

    it("schedules the end of a snooze for the timer sweep", async () => {
      const threadId = (await saveThread(saveCtx(), "t1", [meta()]))!;
      const until = new Date(Date.now() + 3_600_000).toISOString();
      const res = await t.app.inject({
        method: "PATCH",
        url: "/v1/threads",
        payload: { ids: [threadId], patch: { status: "reminder", snoozedUntil: until } },
        headers: headers(),
      });
      expect(res.statusCode).toBe(200);
      const [c] = await t.db.select().from(schema.classifications).where(eq(schema.classifications.threadId, threadId));
      expect(c).toMatchObject({ status: "reminder", nextCheckAt: new Date(until) });
    });
  });
});
