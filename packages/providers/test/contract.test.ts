import { beforeEach, describe, expect, it } from "vitest";
import { createGmailProvider, createOutlookProvider, type MailProvider, type ProviderContext, type WatchTarget } from "../src";
import { fakeGmail } from "./contract/fake-gmail";
import { fakeGraph } from "./contract/fake-graph";
import { DAY, MailboxModel, OWNER, seed } from "./contract/model";

/**
 * The provider contract (design §4), run against both adapters. Each gets the same
 * mailbox, served by a fake of its own API, and must report the same things: the
 * milestone 6 bar is that this file passes for Gmail and Outlook alike.
 */
interface Adapter {
  name: string;
  make(model: MailboxModel): MailProvider;
  target: WatchTarget;
}

const adapters: Adapter[] = [
  {
    name: "gmail",
    make: (model) => createGmailProvider({ clientId: "c", clientSecret: "s", fetch: fakeGmail(model) as typeof fetch }),
    target: { kind: "pubsub", topicName: "projects/p/topics/gmail" },
  },
  {
    name: "outlook",
    make: (model) =>
      createOutlookProvider({ clientId: "c", clientSecret: "s", tenant: "common", fetch: fakeGraph(model) as typeof fetch, now: () => model.now }),
    target: {
      kind: "webhook",
      notificationUrl: "https://api.example/v1/webhooks/graph",
      lifecycleUrl: "https://api.example/v1/webhooks/graph/lifecycle",
      clientState: "secret",
    },
  },
];

const ctx: ProviderContext = { mailboxId: "mb-1", getAccessToken: async () => "access" };

describe.each(adapters)("$name adapter contract", (adapter) => {
  let model: MailboxModel;
  let provider: MailProvider;
  let seeded: ReturnType<typeof seed>;

  beforeEach(() => {
    model = new MailboxModel();
    seeded = seed(model);
    provider = adapter.make(model);
  });

  async function allThreadIds(since: Date, pageSize = 2) {
    const ids = new Set<string>();
    let pageToken: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await provider.listThreadIds(ctx, { since, pageToken, pageSize });
      page.items.forEach((id) => ids.add(id));
      pageToken = page.nextPageToken;
      if (!pageToken) break;
    }
    return ids;
  }

  /** The threads a change set points sync at, removed message ids resolved as sync does. */
  function changedThreads(changes: Awaited<ReturnType<MailProvider["getChanges"]>>, known: Map<string, string>) {
    if (changes.kind !== "changes") throw new Error("expected changes");
    return new Set([...changes.providerThreadIds, ...(changes.removedMessageIds ?? []).map((id) => known.get(id)!)]);
  }

  describe("reading", () => {
    it("lists every conversation with mail in the window, across pages, without spam or trash", async () => {
      expect(await allThreadIds(seeded.since)).toEqual(new Set(["t-q3", "t-digest"]));
      expect(await allThreadIds(new Date(model.now.getTime() - 60 * DAY))).toEqual(new Set(["t-q3", "t-digest", "t-old"]));
    });

    it("reads a conversation oldest first, with who sent what and its state", async () => {
      const messages = await provider.getThread(ctx, "t-q3");
      expect(messages.map((m) => m.providerMessageId)).toEqual([seeded.q3.id, seeded.reply.id]);
      expect(messages.every((m) => m.providerThreadId === "t-q3")).toBe(true);
      expect(messages[0]).toMatchObject({ sentByUser: true, inInbox: false, subject: "Q3 review", from: { email: OWNER.email } });
      expect(messages[1]).toMatchObject({
        sentByUser: false,
        inInbox: true,
        isSpam: false,
        isRead: false,
        isStarred: false,
        internetMessageId: seeded.reply.messageId,
        inReplyTo: seeded.q3.messageId,
        from: { name: "Priya Shah", email: "priya.shah@acme.com" },
        to: [{ name: "Alex Rivera", email: OWNER.email }],
        sentAt: seeded.reply.date,
        snippet: "Can we move Thursday's review to 3pm?",
      });
      const [spam] = await provider.getThread(ctx, "t-spam");
      expect(spam).toMatchObject({ isSpam: true, inInbox: false });
    });

    it("reports a conversation that no longer exists as not-found", async () => {
      await expect(provider.getThread(ctx, "t-missing")).rejects.toMatchObject({ code: "not-found" });
    });

    it("returns message bodies as plain text", async () => {
      expect(await provider.getBodies(ctx, [seeded.reply.id])).toEqual([
        { providerMessageId: seeded.reply.id, text: "Can we move Thursday's review to 3pm?" },
      ]);
    });

    it("searches at the provider and returns conversations", async () => {
      expect(await provider.search(ctx, "digest", 10)).toEqual(["t-digest"]);
    });
  });

  describe("changes", () => {
    let cursor: string;
    const known = new Map<string, string>();

    beforeEach(async () => {
      cursor = await provider.currentCursor(ctx, { since: seeded.since });
      for (const m of model.messages.values()) known.set(m.id, m.thread);
    });

    it("reports nothing when nothing changed", async () => {
      expect(changedThreads(await provider.getChanges(ctx, cursor), known)).toEqual(new Set());
    });

    it("reports a new message, then moves the cursor past it", async () => {
      model.add({ thread: "t-digest", folder: "inbox", from: { email: "news@weekly.test" }, to: [OWNER], subject: "Re: Weekly digest", text: "One more" });
      const changes = await provider.getChanges(ctx, cursor);
      expect(changedThreads(changes, known)).toEqual(new Set(["t-digest"]));
      if (changes.kind !== "changes") throw new Error("expected changes");
      expect(changedThreads(await provider.getChanges(ctx, changes.nextCursor), known)).toEqual(new Set());
    });

    it("reports changes made in the provider's own app: read, archived, deleted for good", async () => {
      model.update(seeded.reply.id, (m) => (m.read = true));
      expect(changedThreads(await provider.getChanges(ctx, cursor), known)).toEqual(new Set(["t-q3"]));

      model.update(seeded.reply.id, (m) => (m.folder = "archive"));
      expect(changedThreads(await provider.getChanges(ctx, cursor), known)).toEqual(new Set(["t-q3"]));

      model.remove([...model.messages.values()].find((m) => m.thread === "t-digest")!.id);
      expect(changedThreads(await provider.getChanges(ctx, cursor), known)).toEqual(new Set(["t-q3", "t-digest"]));
    });

    it("asks for a resync when the history is gone", async () => {
      model.expireHistory();
      expect(await provider.getChanges(ctx, cursor)).toEqual({ kind: "resync-required" });
    });
  });

  describe("actions", () => {
    const state = async (thread: string) => {
      const messages = await provider.getThread(ctx, thread);
      const received = messages.filter((m) => !m.sentByUser);
      return {
        inInbox: received.some((m) => m.inInbox),
        isSpam: received.length > 0 && received.every((m) => m.isSpam),
        read: messages.every((m) => m.isRead),
        starred: messages.some((m) => m.isStarred),
        sentStayInSent: messages.filter((m) => m.sentByUser).every((m) => !m.isSpam),
      };
    };

    it("Done archives and Reopen brings it back, repeatably", async () => {
      await provider.applyActions(ctx, "t-q3", [{ kind: "archive" }]);
      await provider.applyActions(ctx, "t-q3", [{ kind: "archive" }]);
      expect(await state("t-q3")).toMatchObject({ inInbox: false });
      await provider.applyActions(ctx, "t-q3", [{ kind: "unarchive" }]);
      expect(await state("t-q3")).toMatchObject({ inInbox: true });
    });

    it("Spam and Not spam move the received mail", async () => {
      await provider.applyActions(ctx, "t-q3", [{ kind: "spam" }]);
      expect(await state("t-q3")).toMatchObject({ isSpam: true, inInbox: false });
      await provider.applyActions(ctx, "t-q3", [{ kind: "not-spam" }]);
      expect(await state("t-q3")).toMatchObject({ isSpam: false, inInbox: true });
    });

    it("marks read and unread, starred and not", async () => {
      await provider.applyActions(ctx, "t-q3", [{ kind: "read", value: true }, { kind: "star", value: true }]);
      expect(await state("t-q3")).toMatchObject({ read: true, starred: true });
      await provider.applyActions(ctx, "t-q3", [{ kind: "read", value: false }, { kind: "star", value: false }]);
      expect(await state("t-q3")).toMatchObject({ read: false, starred: false });
    });
  });

  describe("sending", () => {
    const reply = () => ({
      from: OWNER,
      to: ["priya.shah@acme.com"],
      cc: [],
      subject: "Re: Q3 review",
      text: "3pm works for me.",
      reply: { providerThreadId: "t-q3", inReplyTo: seeded.reply.messageId, references: [seeded.q3.messageId, seeded.reply.messageId] },
    });

    it("sends a reply into the same conversation", async () => {
      const sent = await provider.send(ctx, reply());
      expect(sent.providerThreadId).toBe("t-q3");
      const messages = await provider.getThread(ctx, "t-q3");
      expect(messages.at(-1)).toMatchObject({ providerMessageId: sent.providerMessageId, sentByUser: true, to: [{ email: "priya.shah@acme.com" }] });
      expect(await provider.getBodies(ctx, [sent.providerMessageId])).toEqual([{ providerMessageId: sent.providerMessageId, text: "3pm works for me." }]);
    });

    it("sends a new message as a new conversation", async () => {
      const sent = await provider.send(ctx, { from: OWNER, to: ["sam@example.com"], cc: [], subject: "Lunch?", text: "Friday?" });
      expect(sent.providerThreadId).not.toBe("t-q3");
      expect(await provider.getThread(ctx, sent.providerThreadId)).toMatchObject([{ subject: "Lunch?", sentByUser: true }]);
    });

    it("keeps a Send later draft out of the conversation until it is sent", async () => {
      const { providerDraftId } = await provider.createDraft(ctx, reply());
      expect(await provider.getThread(ctx, "t-q3")).toHaveLength(2);
      const sent = await provider.sendDraft(ctx, providerDraftId);
      expect(sent.providerThreadId).toBe("t-q3");
      const messages = await provider.getThread(ctx, "t-q3");
      expect(messages).toHaveLength(3);
      expect(messages.at(-1)).toMatchObject({ providerMessageId: sent.providerMessageId, sentByUser: true });
    });

    it("reports a draft the user deleted as not-found", async () => {
      const { providerDraftId } = await provider.createDraft(ctx, reply());
      model.remove([...model.messages.values()].find((m) => m.folder === "drafts")!.id);
      await expect(provider.sendDraft(ctx, providerDraftId)).rejects.toMatchObject({ code: "not-found" });
    });
  });

  describe("calendar", () => {
    const priya = { name: "Priya Shah", email: "priya.shah@acme.com" };
    const start = new Date("2026-12-30T10:00:00Z");
    const end = new Date("2026-12-30T10:30:00Z");
    const inviteToSync = (options: { method?: "REQUEST" | "CANCEL"; asAttachment?: boolean } = {}) =>
      model.invite(
        { thread: "t-sync", subject: "Design sync", from: priya, text: "Invitation", invite: { uid: "uid-sync", method: "REQUEST", asAttachment: options.asAttachment } },
        { start, end, allDay: false, location: "Room 4", organizer: priya, attendees: [priya, OWNER] },
        "uid-sync",
        options.method,
      );

    it("reads an invitation, the owner's answer and the event it put on the calendar", async () => {
      const m = inviteToSync();
      expect(await provider.getInvitation(ctx, m.id, OWNER.email)).toEqual({
        kind: "request",
        icalUid: "uid-sync",
        rsvp: "needs_action",
        providerEventId: model.eventByUid("uid-sync")!.id,
        title: "Design sync",
        start,
        end,
        allDay: false,
        location: "Room 4",
        organizer: priya,
        attendees: [priya, { name: OWNER.name, email: OWNER.email }],
      });
      expect((await provider.getThread(ctx, "t-sync"))[0]).toMatchObject({ hasCalendarPart: true });
    });

    it("reads an invitation sent as an invite.ics attachment", async () => {
      const m = inviteToSync({ asAttachment: true });
      expect(await provider.getInvitation(ctx, m.id, OWNER.email)).toMatchObject({ kind: "request", icalUid: "uid-sync", start, end });
    });

    it("reads a cancellation, and nothing from a message without an invitation", async () => {
      inviteToSync();
      const cancel = inviteToSync({ method: "CANCEL" });
      expect(await provider.getInvitation(ctx, cancel.id, OWNER.email)).toMatchObject({
        kind: "cancel",
        icalUid: "uid-sync",
        details: { title: "Design sync", start, end },
      });
      expect(await provider.getInvitation(ctx, seeded.reply.id, OWNER.email)).toBeNull();
    });

    it("answers accept, maybe and decline, and tells the organizer each time", async () => {
      const invitation = await provider.getInvitation(ctx, inviteToSync().id, OWNER.email);
      if (invitation?.kind !== "request") throw new Error("expected an invitation");
      const event = model.eventByUid("uid-sync")!;
      for (const value of ["accepted", "tentative", "declined"] as const) {
        await provider.rsvp(ctx, { icalUid: invitation.icalUid, providerEventId: invitation.providerEventId, owner: OWNER.email }, value);
        expect(event.response).toBe(value);
      }
      expect(event.responsesSent).toBe(3);
      expect(event.attendees).toHaveLength(2);
    });

    it("says not-found when the invitation is no longer on the calendar", async () => {
      const invitation = await provider.getInvitation(ctx, inviteToSync().id, OWNER.email);
      if (invitation?.kind !== "request") throw new Error("expected an invitation");
      model.events.delete(invitation.providerEventId!);
      await expect(
        provider.rsvp(ctx, { icalUid: "uid-sync", providerEventId: invitation.providerEventId, owner: OWNER.email }, "accepted"),
      ).rejects.toMatchObject({ code: "not-found" });
    });

    it("adds timed and all-day events to the owner's calendar", async () => {
      const timed = await provider.addEvent(ctx, { title: "Budget review", start, end, allDay: false, location: "Room 2" });
      expect(model.events.get(timed.providerEventId)).toMatchObject({ title: "Budget review", start, end, allDay: false, location: "Room 2", attendees: [] });
      const day = new Date("2027-01-15T00:00:00Z");
      const allDay = await provider.addEvent(ctx, { title: "Offsite", start: day, end: new Date("2027-01-16T00:00:00Z"), allDay: true });
      expect(model.events.get(allDay.providerEventId)).toMatchObject({ allDay: true, start: day, end: new Date("2027-01-16T00:00:00Z") });
    });

    it("treats a refused calendar call as forbidden, which leaves mail connected", async () => {
      model.failNext = { status: 403 };
      await expect(provider.addEvent(ctx, { title: "Budget review", start, end, allDay: false })).rejects.toMatchObject({ code: "forbidden" });
    });
  });

  describe("push and failures", () => {
    it("starts push and says when it ends", async () => {
      const watch = await provider.watch(ctx, adapter.target);
      expect(watch.expiresAt.getTime()).toBeGreaterThan(model.now.getTime() + 6 * DAY);
      await provider.stopWatch(ctx, watch.watchId);
    });

    it("maps a revoked grant to auth-revoked", async () => {
      model.failNext = { status: 401 };
      await expect(provider.getThread(ctx, "t-q3")).rejects.toMatchObject({ code: "auth-revoked" });
    });

    it("maps throttling to rate-limited with the provider's wait", async () => {
      model.failNext = { status: 429, headers: { "retry-after": "12" } };
      await expect(provider.getBodies(ctx, [seeded.reply.id])).rejects.toMatchObject({ code: "rate-limited", retryAfterMs: 12_000 });
    });

    it("maps a server error to transient", async () => {
      model.failNext = { status: 503 };
      await expect(provider.getBodies(ctx, [seeded.reply.id])).rejects.toMatchObject({ code: "transient" });
    });
  });
});
