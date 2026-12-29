import { describe, expect, it, vi } from "vitest";
import { pollMailboxes } from "./poll";

describe("pollMailboxes", () => {
  it("queues a changes sync per mailbox and re-queues sends a minute overdue", async () => {
    const now = new Date("2026-12-28T12:00:00Z");
    const deps = {
      mailboxesToPoll: async () => ["m1", "m2"],
      overdueSends: vi.fn(async () => ["s1"]),
      enqueueSync: vi.fn(async () => {}),
      scheduleSend: vi.fn(async () => {}),
      now: () => now,
    };
    expect(await pollMailboxes(deps)).toEqual({ mailboxes: 2, overdueSends: 1 });
    expect(deps.enqueueSync.mock.calls).toEqual([
      [{ mailboxId: "m1", kind: "changes", since: "", processed: 0 }],
      [{ mailboxId: "m2", kind: "changes", since: "", processed: 0 }],
    ]);
    expect(deps.overdueSends).toHaveBeenCalledWith(new Date("2026-12-28T11:59:00Z"));
    expect(deps.scheduleSend).toHaveBeenCalledWith({ scheduledSendId: "s1" }, now);
  });
});
