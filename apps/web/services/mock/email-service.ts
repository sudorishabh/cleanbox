import { addDays } from "date-fns";
import { computeCounts, matchesFilter, sortThreads } from "@/lib/filters";
import { parseNaturalLanguage } from "@/lib/nl-search";
import type { Thread } from "@/lib/types";
import type { EmailService } from "../types";
import { findAccount, findThread, getDb, persistThreads, visibleThreads } from "./db";
import { simulate } from "./simulate";

const PRIORITY_SCORE = { high: 85, medium: 50, low: 15 } as const;

export const mockEmailService: EmailService = {
  getThreads(filter) {
    return simulate(
      () => ({ threads: sortThreads(visibleThreads().filter((t) => matchesFilter(t, filter))), nextCursor: null }),
      { canFail: true },
    );
  },

  getThread(id) {
    return simulate(() => visibleThreads().find((t) => t.id === id) ?? null, { latency: 200 });
  },

  getCounts(filter) {
    return simulate(
      () =>
        computeCounts(
          visibleThreads().filter((t) => !filter?.accountIds?.length || filter.accountIds.includes(t.accountId)),
        ),
      { latency: 150 },
    );
  },

  updateThreads(ids, patch) {
    return simulate(
      () => {
        const updated = ids.map((id) => {
          const thread = findThread(id);
          const { priorityLevel, ...rest } = patch;
          Object.assign(thread, rest);
          if (patch.status && patch.status !== "reminder") {
            thread.snoozedUntil = undefined;
            thread.reminderNote = undefined;
          }
          if (priorityLevel) {
            thread.priority = {
              level: priorityLevel,
              score: PRIORITY_SCORE[priorityLevel],
              reasons: ["Set by you"],
            };
          }
          return thread;
        });
        persistThreads(ids);
        return updated;
      },
      { latency: 120 },
    );
  },

  restoreThreads(snapshots) {
    return simulate(
      () => {
        const db = getDb();
        for (const snap of snapshots) {
          const i = db.threads.findIndex((t) => t.id === snap.id);
          if (i >= 0) db.threads[i] = structuredClone(snap) as Thread;
        }
        persistThreads(snapshots.map((t) => t.id));
      },
      { latency: 80 },
    );
  },

  setActionItem(threadId, itemId, done) {
    return simulate(
      () => {
        const item = findThread(threadId).insights?.actionItems.find((a) => a.id === itemId);
        if (item) item.done = done;
      },
      { latency: 80 },
    );
  },

  correctCategory(id, correction) {
    return simulate(
      () => {
        const thread = findThread(id);
        if (correction.to.kind === "status") thread.status = correction.to.value;
        else thread.type = correction.to.value;
        if (thread.insights) thread.insights.categoryConfidence = 1;
        persistThreads([id]);
        return thread;
      },
      { latency: 200 },
    );
  },

  parseSearch(text) {
    return simulate(
      () => {
        const db = getDb();
        const aliases: Record<string, string> = {};
        for (const a of db.accounts) {
          aliases[a.provider] = a.id;
          aliases[a.displayName.toLowerCase()] = a.id;
        }
        return parseNaturalLanguage(text, { now: new Date(), accountAliases: aliases });
      },
      { latency: 450 },
    );
  },

  send(email) {
    return simulate(
      () => {
        if (!email.threadId) return { scheduledFor: email.scheduledFor };
        const db = getDb();
        const thread = findThread(email.threadId);
        const account = findAccount(email.accountId);
        const now = new Date();
        const sentAt = email.scheduledFor ?? now.toISOString();
        const recipients = email.to.map((address) => {
          const known = thread.participants.find((p) => p.email === address);
          return known ?? { name: address.split("@")[0], email: address };
        });
        thread.messages.push({
          id: `${thread.id}-m${thread.messages.length}`,
          threadId: thread.id,
          from: { name: "Alex Morgan", email: account.email },
          to: recipients,
          sentAt,
          bodyText: email.bodyText,
          attachments: [],
          isFromMe: true,
        });
        thread.lastMessageAt = sentAt;
        thread.snippet = email.bodyText.replace(/\s+/g, " ").slice(0, 160);
        thread.unread = false;
        thread.status = email.remindAfterDays ? "waiting" : "done";
        if (email.remindAfterDays && recipients[0]) {
          const id = `fu-${thread.id}`;
          db.followUps = [
            ...db.followUps.filter((f) => f.id !== id),
            {
              id,
              threadId: thread.id,
              accountId: thread.accountId,
              state: "pending",
              createdAt: sentAt,
              dueAt: addDays(new Date(sentAt), email.remindAfterDays).toISOString(),
              waitingOn: recipients[0],
              suggestedNudge: `Hi ${recipients[0].name.split(" ")[0]},\n\nFollowing up on my note below. Any update?\n\nThanks,\nAlex`,
            },
          ];
          thread.followUpId = id;
        }
        persistThreads([thread.id]);
        return { threadId: thread.id, scheduledFor: email.scheduledFor };
      },
      { latency: 700 },
    );
  },

  unsubscribe(threadId) {
    return simulate(
      () => {
        const thread = findThread(threadId);
        thread.status = "done";
        if (thread.insights) thread.insights.unsubscribeSuggested = false;
        persistThreads([threadId]);
      },
      { latency: 600 },
    );
  },
};
