import { schema } from "@clearbox/db";
import { sealMeeting } from "@clearbox/db/sealed";
import { saveThread, tokenColumns } from "@clearbox/mail";
import { ProviderError, type MailProvider, type NewEvent, type ProviderMessageMeta } from "@clearbox/providers";
import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/sessions";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";
const ME = "alex@acme.com";
const priya = { name: "Priya Shah", email: "priya@partner.com" };
const start = new Date("2026-12-30T10:00:00Z");
const end = new Date("2026-12-30T10:30:00Z");

const meta = (): ProviderMessageMeta => ({
  providerMessageId: "m1",
  providerThreadId: "t1",
  internetMessageId: "first@partner.com",
  subject: "Invitation: Design sync",
  snippet: "You're invited",
  from: priya,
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
  hasCalendarPart: true,
});

function fakeCalendar() {
  const state = {
    rsvps: [] as { icalUid: string; providerEventId?: string; owner: string; value: string }[],
    events: [] as NewEvent[],
    error: null as ProviderError | null,
  };
  const fail = () => {
    const error = state.error;
    state.error = null;
    if (error) throw error;
  };
  const provider = {
    provider: "gmail",
    requiredScopes: [],
    async rsvp(_ctx: unknown, p: { icalUid: string; providerEventId?: string; owner: string }, value: string) {
      fail();
      state.rsvps.push({ ...p, value });
    },
    async addEvent(_ctx: unknown, event: NewEvent) {
      fail();
      state.events.push(event);
      return { providerEventId: "event-new" };
    },
  } as unknown as MailProvider;
  return { provider, state };
}

describe.skipIf(!hasServices)("meetings (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const calendar = fakeCalendar();
  let userId: string;
  let mailboxId: string;
  let threadId: string;
  let session: { cookie: string; csrf: string };

  beforeAll(async () => {
    t = await createTestApp({}, undefined, { mailProviders: { gmail: calendar.provider } });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    Object.assign(calendar.state, { rsvps: [], events: [], error: null });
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
    threadId = (await saveThread(
      { db: t.db, contentKeys: t.config.contentKeys, mailbox: { id: mailboxId, userId, email: ME }, followUpDays: 3, now: new Date() },
      "t1",
      [meta()],
    ))!;
    const s = await createSession(t.db, t.config.sessionSecrets, userId);
    session = { cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken };
  });

  const headers = () => ({ cookie: session.cookie, origin: ORIGIN, "x-csrf-token": session.csrf });
  const post = (url: string, payload?: object) => t.app.inject({ method: "POST", url, payload, headers: headers() });
  const get = (url: string) => t.app.inject({ method: "GET", url, headers: { cookie: session.cookie } });
  const meeting = async ({ location, ...over }: Partial<typeof schema.meetings.$inferInsert> & { location?: string } = {}) => {
    const id = uuidv7();
    const [row] = await t.db
      .insert(schema.meetings)
      .values({
        id,
        userId,
        threadId,
        mailboxId,
        kind: "meeting",
        change: "invite",
        ...sealMeeting(t.config.contentKeys, id, { title: "Design sync", location: location ?? null, joinUrl: null }),
        startAt: start,
        endAt: end,
        allDay: false,
        organizer: priya,
        attendees: [priya, { name: ME, email: ME }],
        rsvp: "needs_action",
        icalUid: "uid-sync",
        source: "ical",
        ...over,
      })
      .returning();
    return row!;
  };

  it("lists the user's meetings in a range", async () => {
    const row = await meeting({ location: "Room 4" });
    const all = await get("/v1/meetings");
    expect(all.statusCode).toBe(200);
    expect(all.json()).toEqual([expect.objectContaining({ id: row.id, threadId, accountId: mailboxId, title: "Design sync", location: "Room 4", invitation: true })]);
    expect((await get(`/v1/meetings?from=${end.toISOString()}`)).json()).toEqual([]);
    expect((await get("/v1/meetings?from=tomorrow")).statusCode).toBe(400);
    expect((await t.app.inject({ method: "GET", url: "/v1/meetings" })).statusCode).toBe(401);
  });

  it("answers an invitation as the mailbox owner and keeps the answer", async () => {
    const row = await meeting({ providerEventId: "event-1" });
    const res = await post(`/v1/meetings/${row.id}/rsvp`, { value: "accepted" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: row.id, rsvp: "accepted" });
    expect(calendar.state.rsvps).toEqual([{ icalUid: "uid-sync", providerEventId: "event-1", owner: ME, value: "accepted" }]);
    expect((await post(`/v1/meetings/${row.id}/rsvp`, { value: "needs_action" })).statusCode).toBe(400);
    expect((await post(`/v1/meetings/${uuidv7()}/rsvp`, { value: "accepted" })).statusCode).toBe(404);
  });

  it("says why an answer failed, without the meeting's details", async () => {
    const row = await meeting();
    const failure = async (error: ProviderError) => {
      calendar.state.error = error;
      const res = await post(`/v1/meetings/${row.id}/rsvp`, { value: "declined" });
      expect(res.body).not.toContain("Design sync");
      return { status: res.statusCode, code: res.json().error.code };
    };
    expect(await failure(new ProviderError("forbidden", "calendar: 403"))).toEqual({ status: 403, code: "calendar_access" });
    expect(await failure(new ProviderError("not-found", "calendar: no event"))).toEqual({ status: 404, code: "not_on_calendar" });
    expect(await failure(new ProviderError("transient", "calendar: 503"))).toEqual({ status: 502, code: "provider_unavailable" });
    expect(await failure(new ProviderError("auth-revoked", "invalid_grant"))).toEqual({ status: 409, code: "reconnect_required" });
    const [mailbox] = await t.db.select().from(schema.mailboxes).where(eq(schema.mailboxes.id, mailboxId));
    expect(mailbox!.syncState).toBe("disconnected");
    const [kept] = await t.db.select().from(schema.meetings);
    expect(kept!.rsvp).toBe("needs_action");
  });

  it("won't answer a meeting read from the text of an email", async () => {
    const row = await meeting({ source: "ai", icalUid: null });
    const res = await post(`/v1/meetings/${row.id}/rsvp`, { value: "accepted" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("no_invitation");
    expect(calendar.state.rsvps).toEqual([]);
  });

  it("adds a meeting to the calendar once", async () => {
    const row = await meeting({ source: "ai", icalUid: null });
    const res = await post(`/v1/meetings/${row.id}/calendar`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: row.id, addedToCalendar: true });
    expect(calendar.state.events).toEqual([{ title: "Design sync", start, end, allDay: false }]);
    expect((await post(`/v1/meetings/${row.id}/calendar`)).statusCode).toBe(200);
    expect(calendar.state.events).toHaveLength(1);
  });
});
