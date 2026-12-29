import { createDb, schema } from "@clearbox/db";
import { openMeeting, sealMeeting } from "@clearbox/db/sealed";
import { resetTestDatabase } from "@clearbox/db/testing";
import { parseKeyRing } from "@clearbox/shared/crypto";
import { ProviderError, type Invitation } from "@clearbox/providers";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addMeetingToCalendar, listMeetings, MeetingError, rsvpMeeting, runInvitationJob, saveThread, tokenColumns } from "../src";
import { fakeProvider } from "./fake-provider";
import { hoursAgo, ME, meta, mine, NOW } from "./meta";

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
const ring = () => parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);

const priya = { name: "Priya Shah", email: "priya@acme.com" };
const start = new Date("2026-12-30T10:00:00Z");
const end = new Date("2026-12-30T10:30:00Z");
const request = (over: Partial<Invitation & { kind: "request" }> = {}): Invitation => ({
  kind: "request",
  icalUid: "uid-sync",
  rsvp: "needs_action",
  providerEventId: "event-1",
  title: "Design sync",
  start,
  end,
  allDay: false,
  location: "Room 4",
  organizer: priya,
  attendees: [priya, { email: ME }],
  ...over,
});

describe.skipIf(!url)("meetings from invitations (integration)", () => {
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
        ...tokenColumns(tokenKeys, mailboxId, { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }),
      });
  });

  const invitationMessages: string[][] = [];
  const saveCtx = () => ({
    db: db(),
    contentKeys,
    mailbox: { id: mailboxId, userId, email: ME },
    followUpDays: 3,
    now: NOW,
    invitations: (_threadId: string, ids: string[]) => invitationMessages.push(ids),
  });
  const deps = (provider: ReturnType<typeof fakeProvider>["provider"]) => ({ db: db(), redis, providers: { gmail: provider }, tokenKeys, contentKeys });
  /** Stored meetings with their sealed text opened. */
  const meetings = async () => (await db().select().from(schema.meetings)).map((m) => ({ ...m, ...openMeeting(contentKeys, m) }));
  const notifications = async () => (await db().select().from(schema.notifications)).map((n) => n.kind);

  it("hands new, recent invitations from others to the calendar queue, once", async () => {
    invitationMessages.length = 0;
    const invite = meta({ providerMessageId: "inv", hasCalendarPart: true });
    const old = meta({ providerMessageId: "old", hasCalendarPart: true, sentAt: hoursAgo(24 * 40) });
    const sent = mine({ providerMessageId: "sent", hasCalendarPart: true });
    await saveThread(saveCtx(), "t1", [old, invite, sent]);
    await saveThread(saveCtx(), "t1", [old, invite, sent]);
    expect(invitationMessages).toEqual([["inv"]]);
  });

  it("keeps an invitation's meeting, follows a new time, and a cancellation, telling the user once each", async () => {
    const threadId = (await saveThread(saveCtx(), "t1", [meta({ providerMessageId: "inv", hasCalendarPart: true })]))!;
    // What the model read from the text gives way to the invitation.
    const aiId = "0194a0c0-0000-7000-8000-0000000000a1";
    await db().insert(schema.meetings).values({
      id: aiId,
      userId,
      threadId,
      mailboxId,
      kind: "meeting",
      change: "invite",
      ...sealMeeting(contentKeys, aiId, { title: "Sync (from text)", location: null, joinUrl: null }),
      startAt: start,
      endAt: end,
      allDay: false,
      organizer: priya,
      attendees: [],
      rsvp: "needs_action",
      source: "ai",
    });
    const fake = fakeProvider({});
    const job = { mailboxId, threadId, providerMessageId: "inv" };

    fake.state.invitations.set("inv", request());
    expect(await runInvitationJob(deps(fake.provider), job)).toBe("saved");
    expect(await meetings()).toEqual([
      expect.objectContaining({
        threadId,
        source: "ical",
        icalUid: "uid-sync",
        change: "invite",
        title: "Design sync",
        startAt: start,
        location: "Room 4",
        organizer: priya,
        attendees: [priya, { name: ME, email: ME }],
        rsvp: "needs_action",
        providerEventId: "event-1",
        addedToCalendar: true,
      }),
    ]);
    expect(await notifications()).toEqual([]);
    // Only ciphertext is stored.
    const [stored] = await db().select().from(schema.meetings);
    expect(Buffer.concat([stored!.titleEnc, stored!.locationEnc!]).toString("latin1")).not.toMatch(/Design sync|Room 4/);

    const later = new Date(start.getTime() + 3_600_000);
    fake.state.invitations.set("inv", request({ start: later, end: new Date(later.getTime() + 1_800_000) }));
    expect(await runInvitationJob(deps(fake.provider), job)).toBe("rescheduled");
    expect((await meetings())[0]).toMatchObject({ change: "reschedule", startAt: later, previousStartAt: start });

    fake.state.invitations.set("inv", { kind: "cancel", icalUid: "uid-sync" });
    expect(await runInvitationJob(deps(fake.provider), job)).toBe("canceled");
    await runInvitationJob(deps(fake.provider), job);
    expect((await meetings())[0]).toMatchObject({ change: "cancellation" });
    expect(await notifications()).toEqual(["meeting_change", "meeting_change"]);
  });

  it("keeps an answer given in Clearbox when Gmail's copy of an update says unanswered", async () => {
    const threadId = (await saveThread(saveCtx(), "t1", [meta({ providerMessageId: "inv", hasCalendarPart: true })]))!;
    const fake = fakeProvider({});
    fake.state.invitations.set("inv", request());
    await runInvitationJob(deps(fake.provider), { mailboxId, threadId, providerMessageId: "inv" });
    await db().update(schema.meetings).set({ rsvp: "accepted" });
    await runInvitationJob(deps(fake.provider), { mailboxId, threadId, providerMessageId: "inv" });
    expect((await meetings())[0]).toMatchObject({ rsvp: "accepted" });
    fake.state.invitations.set("inv", request({ rsvp: "declined" }));
    await runInvitationJob(deps(fake.provider), { mailboxId, threadId, providerMessageId: "inv" });
    expect((await meetings())[0]).toMatchObject({ rsvp: "declined" });
  });

  it("ends quietly without calendar access or the message, and retries a passing failure", async () => {
    const threadId = (await saveThread(saveCtx(), "t1", [meta({ providerMessageId: "inv", hasCalendarPart: true })]))!;
    const fake = fakeProvider({});
    const job = { mailboxId, threadId, providerMessageId: "inv" };
    expect(await runInvitationJob(deps(fake.provider), job)).toBe("none");
    fake.state.calendarError = new ProviderError("forbidden", "calendar: 403");
    expect(await runInvitationJob(deps(fake.provider), job)).toBe("skipped");
    fake.state.calendarError = new ProviderError("transient", "messages.get: 503");
    await expect(runInvitationJob(deps(fake.provider), job)).rejects.toThrow(ProviderError);
    expect(await runInvitationJob(deps(fake.provider), { ...job, threadId: "0194a0c0-0000-7000-8000-00000000beef" })).toBe("skipped");
    expect(await meetings()).toEqual([]);
    expect((await db().select().from(schema.mailboxes).where(eq(schema.mailboxes.id, mailboxId)))[0]!.syncState).toBe("synced");
  });

  async function invited(fake: ReturnType<typeof fakeProvider>, over: Parameters<typeof request>[0] = {}) {
    const threadId = (await saveThread(saveCtx(), "t1", [meta({ providerMessageId: "inv", hasCalendarPart: true })]))!;
    fake.state.invitations.set("inv", request(over));
    await runInvitationJob(deps(fake.provider), { mailboxId, threadId, providerMessageId: "inv" });
    return (await meetings())[0]!;
  }

  it("lists meetings in a range, earliest first, in the web app's shape", async () => {
    const fake = fakeProvider({});
    const row = await invited(fake);
    expect(await listMeetings({ db: db(), contentKeys }, userId)).toEqual([
      {
        id: row.id,
        threadId: row.threadId,
        accountId: mailboxId,
        kind: "meeting",
        change: "invite",
        title: "Design sync",
        start: start.toISOString(),
        end: end.toISOString(),
        allDay: false,
        location: "Room 4",
        organizer: priya,
        attendees: [priya, { name: ME, email: ME }],
        rsvp: "needs_action",
        addedToCalendar: true,
        invitation: true,
      },
    ]);
    expect(await listMeetings({ db: db(), contentKeys }, userId, { from: end })).toEqual([]);
    expect(await listMeetings({ db: db(), contentKeys }, userId, { to: start })).toEqual([]);
    expect(await listMeetings({ db: db(), contentKeys }, userId, { from: start, to: end })).toHaveLength(1);
  });

  it("answers an invitation at the provider and keeps the answer", async () => {
    const fake = fakeProvider({});
    const row = await invited(fake);
    const answered = await rsvpMeeting(deps(fake.provider), userId, row.id, "tentative");
    expect(answered.rsvp).toBe("tentative");
    expect(fake.calls.rsvps).toEqual([{ icalUid: "uid-sync", providerEventId: "event-1", value: "tentative" }]);
    expect((await meetings())[0]).toMatchObject({ rsvp: "tentative" });

    // A failed answer changes nothing here; a revoked grant disconnects the mailbox.
    fake.state.calendarError = new ProviderError("forbidden", "calendar: 403");
    await expect(rsvpMeeting(deps(fake.provider), userId, row.id, "declined")).rejects.toMatchObject({ code: "forbidden" });
    fake.state.calendarError = new ProviderError("auth-revoked", "calendar: 401");
    await expect(rsvpMeeting(deps(fake.provider), userId, row.id, "declined")).rejects.toMatchObject({ code: "reconnect_required" });
    expect((await meetings())[0]).toMatchObject({ rsvp: "tentative" });
    expect((await db().select().from(schema.mailboxes))[0]!.syncState).toBe("disconnected");
  });

  it("won't answer a meeting read from text, a canceled one, or another user's", async () => {
    const fake = fakeProvider({});
    const row = await invited(fake);
    await expect(rsvpMeeting(deps(fake.provider), "0194a0c0-0000-7000-8000-00000000beef", row.id, "accepted")).rejects.toMatchObject({
      code: "not_found",
    });
    await db().update(schema.meetings).set({ change: "cancellation" });
    await expect(rsvpMeeting(deps(fake.provider), userId, row.id, "accepted")).rejects.toMatchObject({ code: "canceled" });
    await db().update(schema.meetings).set({ change: "invite", source: "ai", icalUid: null });
    await expect(rsvpMeeting(deps(fake.provider), userId, row.id, "accepted")).rejects.toBeInstanceOf(MeetingError);
    expect(fake.calls.rsvps).toEqual([]);
  });

  it("adds a meeting to the calendar once, keeping the event it made", async () => {
    const fake = fakeProvider({});
    const row = await invited(fake, { providerEventId: undefined });
    expect(row.addedToCalendar).toBe(false);
    const added = await addMeetingToCalendar(deps(fake.provider), userId, row.id);
    expect(added.addedToCalendar).toBe(true);
    expect(fake.calls.events).toEqual([{ title: "Design sync", start, end, allDay: false, location: "Room 4", icalUid: "uid-sync" }]);
    expect((await meetings())[0]).toMatchObject({ providerEventId: "event-1", addedToCalendar: true });
    await addMeetingToCalendar(deps(fake.provider), userId, row.id);
    expect(fake.calls.events).toHaveLength(1);
  });
});
