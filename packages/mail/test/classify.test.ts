import { describe, expect, it } from "vitest";
import { adjustPriority, classifyThread, type UserState } from "../src/classify";
import { hoursAgo, ME, meta, mine, NOW } from "./meta";

const noUser: UserState = { doneAt: null, snoozedUntil: null, statusOverride: null, lockedType: null, lockedPriority: null };
const classify = (messages: ReturnType<typeof meta>[], user: Partial<UserState> = {}) =>
  classifyThread({ messages, mailboxEmail: ME, followUpDays: 3, now: NOW, user: { ...noUser, ...user } });

describe("classifyThread", () => {
  it("a person writing to me directly needs a reply, with medium-high priority while unread", () => {
    const c = classify([meta()]);
    expect(c).toMatchObject({ status: "needs_reply", type: null, responseExpectation: "from_me", priorityLevel: "medium", source: "signal" });
    expect(c.priorityReasons).toEqual(["Waiting on your reply", "Unread"]);
    expect(c.reason).toMatch(/directly/);
  });

  it("being copied is for my information", () => {
    expect(classify([meta({ to: [{ email: "sam@acme.com" }], cc: [{ email: ME }] })]).status).toBe("fyi");
  });

  it("my own last message waits, then becomes follow up due after the setting", () => {
    expect(classify([meta({ sentAt: hoursAgo(5) }), mine({ sentAt: hoursAgo(4) })]).status).toBe("waiting");
    expect(classify([meta({ sentAt: hoursAgo(100) }), mine({ sentAt: hoursAgo(80) })]).status).toBe("follow_up_due");
  });

  it.each([
    ["newsletter", meta({ listUnsubscribe: { url: "https://x.io/u", oneClick: true }, listId: "x" }), "newsletter"],
    ["promotion", meta({ providerCategoryHint: "promotions", listUnsubscribe: { url: "https://x.io/u", oneClick: false } }), "promotion"],
    ["receipt", meta({ subject: "Your order #1042 has shipped", from: { email: "orders@shop.io" } }), "receipt"],
    ["invite", meta({ hasCalendarPart: true }), "meeting"],
    ["spam", meta({ isSpam: true, inInbox: false }), "spam"],
  ])("a %s gets its type from signals and expects no reply", (_label, m, type) => {
    const c = classify([m]);
    expect(c.type).toBe(type);
    expect(c.responseExpectation).toBe("none");
    expect(c.status).not.toBe("needs_reply");
  });

  it("automated and no-reply senders expect no reply", () => {
    expect(classify([meta({ automated: true })]).status).toBe("fyi");
    expect(classify([meta({ from: { email: "no-reply@bank.example" } })]).status).toBe("fyi");
    expect(classify([meta({ providerCategoryHint: "updates" })]).status).toBe("fyi");
  });

  it("an archived thread is done", () => {
    expect(classify([meta({ inInbox: false })]).status).toBe("done");
  });

  it("keeps what the user set: done, snooze, manual status, type and priority", () => {
    expect(classify([meta()], { doneAt: hoursAgo(1) }).status).toBe("done");
    expect(classify([meta()], { snoozedUntil: new Date(NOW.getTime() + 60_000) }).status).toBe("reminder");
    expect(classify([meta()], { statusOverride: { status: "waiting", setAt: hoursAgo(1) } }).status).toBe("waiting");
    const locked = classify([meta({ listId: "x" })], { lockedType: { type: "receipt" }, lockedPriority: { level: "high" } });
    expect(locked).toMatchObject({ type: "receipt", priorityLevel: "high", source: "user", confidence: 1 });
  });

  it("a new message overrides an earlier done or manual status", () => {
    expect(classify([meta({ sentAt: hoursAgo(1) })], { doneAt: hoursAgo(2) }).status).toBe("needs_reply");
  });

  it("types a thread by the last message from someone else, not by my reply", () => {
    const c = classify([meta({ listUnsubscribe: { url: "https://x.io/u", oneClick: false } }), mine()]);
    expect(c.type).toBe("newsletter");
  });
});

describe("adjustPriority", () => {
  const none = { vipSender: false, dueWithin48h: false, repliesToSender: 0 };
  it("keeps the model's level when nothing else is known", () => {
    expect(adjustPriority({ level: "high", reasons: ["Client asks for sign-off"] }, none)).toEqual({
      level: "high",
      score: 80,
      reasons: ["Client asks for sign-off"],
    });
  });
  it("raises it for a near deadline and a sender the user writes to, listing those reasons first", () => {
    const p = adjustPriority({ level: "low", reasons: ["a", "b", "c"] }, { vipSender: false, dueWithin48h: true, repliesToSender: 4 });
    expect(p).toEqual({ level: "medium", score: 45, reasons: ["Due within 2 days", "You often write to this sender", "a"] });
  });
  it("caps the score at 100", () => {
    expect(adjustPriority({ level: "high", reasons: [] }, { vipSender: true, dueWithin48h: true, repliesToSender: 9 }).score).toBe(100);
  });
});
