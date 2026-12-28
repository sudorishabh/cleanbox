import { describe, expect, it } from "vitest";
import { detectStatus, type StatusInput } from "./detect-status";

const now = new Date("2026-12-28T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

const base: StatusInput = {
  inInbox: true,
  doneAt: null,
  providerSpam: false,
  snoozedUntil: null,
  now,
  lastMessageFromMe: false,
  lastMessageAt: hoursAgo(2),
  responseExpectation: "from_me",
  followUpDays: 3,
};
const status = (over: Partial<StatusInput>) => detectStatus({ ...base, ...over });

describe("detectStatus", () => {
  describe("1. done", () => {
    it("when marked done in the app after the last message", () => {
      expect(status({ doneAt: hoursAgo(1) })).toBe("done");
    });
    it("when archived or marked spam at the provider", () => {
      expect(status({ inInbox: false })).toBe("done");
      expect(status({ providerSpam: true })).toBe("done");
    });
    it("but a reply to a done thread brings it back", () => {
      expect(status({ doneAt: hoursAgo(3), lastMessageAt: hoursAgo(2) })).toBe("needs_reply");
    });
  });

  describe("2. reminder", () => {
    it("while snoozed", () => {
      expect(status({ snoozedUntil: new Date(now.getTime() + 60_000) })).toBe("reminder");
    });
    it("not once the snooze has expired", () => {
      expect(status({ snoozedUntil: now })).toBe("needs_reply");
    });
    it("loses to done", () => {
      expect(status({ inInbox: false, snoozedUntil: new Date(now.getTime() + 60_000) })).toBe("done");
    });
  });

  describe("3. manual status", () => {
    it("holds when set after the last message", () => {
      expect(status({ userStatusOverride: { status: "fyi", setAt: hoursAgo(1) } })).toBe("fyi");
    });
    it("is cleared by a newer message", () => {
      expect(status({ userStatusOverride: { status: "fyi", setAt: hoursAgo(3) } })).toBe("needs_reply");
    });
  });

  describe("4. needs reply", () => {
    it("when someone else wrote last and expects me to answer", () => {
      expect(status({})).toBe("needs_reply");
    });
    it("not for an auto-reply or newsletter that expects nothing", () => {
      expect(status({ responseExpectation: "none" })).toBe("fyi");
    });
  });

  describe("5 and 6. waiting, then follow up due", () => {
    const mine = { lastMessageFromMe: true, responseExpectation: "from_others" as const };
    it("waits up to exactly the follow-up setting", () => {
      expect(status({ ...mine, lastMessageAt: hoursAgo(72) })).toBe("waiting");
    });
    it("is due one minute after it", () => {
      expect(status({ ...mine, lastMessageAt: new Date(hoursAgo(72).getTime() - 60_000) })).toBe("follow_up_due");
    });
    it("uses a per-thread follow-up time when there is one", () => {
      expect(status({ ...mine, followUpDueAt: hoursAgo(1) })).toBe("follow_up_due");
      expect(status({ ...mine, lastMessageAt: hoursAgo(100), followUpDueAt: new Date(now.getTime() + 1) })).toBe("waiting");
    });
  });

  describe("7. fyi", () => {
    it("for my own message that asks nothing", () => {
      expect(status({ lastMessageFromMe: true, responseExpectation: "none" })).toBe("fyi");
    });
  });
});
