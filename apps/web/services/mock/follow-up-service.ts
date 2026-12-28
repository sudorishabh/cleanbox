import { addDays } from "date-fns";
import type { FollowUp } from "@/lib/types";
import type { FollowUpService } from "../types";
import { connectedAccounts, findThread, getDb } from "./db";
import { simulate } from "./simulate";

export const mockFollowUpService: FollowUpService = {
  list() {
    return simulate(() => {
      const connected = new Set(connectedAccounts().map((a) => a.id));
      return getDb()
        .followUps.filter((f) => connected.has(f.accountId))
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    });
  },

  create(threadId, days) {
    return simulate(
      () => {
        const db = getDb();
        const thread = findThread(threadId);
        const waitingOn = thread.participants[0] ?? thread.messages[0].from;
        const now = new Date();
        const followUp: FollowUp = {
          id: `fu-${threadId}`,
          threadId,
          accountId: thread.accountId,
          state: "pending",
          createdAt: now.toISOString(),
          dueAt: addDays(now, days).toISOString(),
          waitingOn,
          suggestedNudge: `Hi ${waitingOn.name.split(" ")[0]},\n\nFollowing up on "${thread.subject}". Any update when you get a moment?\n\nThanks,\nAlex`,
        };
        db.followUps = [...db.followUps.filter((f) => f.id !== followUp.id), followUp];
        thread.followUpId = followUp.id;
        return followUp;
      },
      { latency: 300 },
    );
  },
};
