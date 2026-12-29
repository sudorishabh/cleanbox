import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ACTION_STATUSES, type ActionStatus } from "../domain";
import { detectStatus, type ResponseExpectation } from "./detect-status";

/** One fixture thread (test/fixtures/status/*.json) and the status it must get. */
interface StatusFixture {
  name: string;
  /** The row of design §6 the fixture exercises. */
  rule: number;
  description: string;
  now: string;
  followUpDays: number;
  responseExpectation: ResponseExpectation;
  thread: {
    inInbox: boolean;
    providerSpam: boolean;
    doneAt: string | null;
    snoozedUntil: string | null;
    statusOverride: { status: ActionStatus; setAt: string } | null;
    followUpDueAt: string | null;
    /** Oldest first. */
    messages: { fromMe: boolean; at: string }[];
  };
  expected: ActionStatus;
}

const dir = fileURLToPath(new URL("../../test/fixtures/status/", import.meta.url));
const fixtures: StatusFixture[] = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(dir + f, "utf8")));
const date = (s: string | null) => (s ? new Date(s) : null);

describe("status fixtures", () => {
  it("cover every rule of design §6", () => {
    expect(new Set(fixtures.map((f) => f.rule))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7]));
    for (const f of fixtures) expect(ACTION_STATUSES).toContain(f.expected);
  });

  it.each(fixtures.map((f) => [f.name, f] as const))("%s", (_name, f) => {
    const last = f.thread.messages[f.thread.messages.length - 1]!;
    const status = detectStatus({
      inInbox: f.thread.inInbox,
      providerSpam: f.thread.providerSpam,
      doneAt: date(f.thread.doneAt),
      snoozedUntil: date(f.thread.snoozedUntil),
      now: new Date(f.now),
      lastMessageFromMe: last.fromMe,
      lastMessageAt: new Date(last.at),
      responseExpectation: f.responseExpectation,
      followUpDays: f.followUpDays,
      followUpDueAt: date(f.thread.followUpDueAt),
      userStatusOverride: f.thread.statusOverride && {
        status: f.thread.statusOverride.status,
        setAt: new Date(f.thread.statusOverride.setAt),
      },
    });
    expect(status, f.description).toBe(f.expected);
  });
});
