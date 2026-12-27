import { computeCounts, matchesFilter, sortThreads } from "@/lib/filters";
import { parseNaturalLanguage } from "@/lib/nl-search";
import type { Thread } from "@/lib/types";
import type { EmailService } from "../types";
import { findThread, getDb, visibleThreads } from "./db";
import { simulate } from "./simulate";

const PRIORITY_SCORE = { high: 85, medium: 50, low: 15 } as const;

export const mockEmailService: EmailService = {
  getThreads(filter) {
    return simulate(() => sortThreads(visibleThreads().filter((t) => matchesFilter(t, filter))), {
      canFail: true,
    });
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
      () =>
        ids.map((id) => {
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
        }),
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

  unsubscribe(threadId) {
    return simulate(
      () => {
        const thread = findThread(threadId);
        thread.status = "done";
        if (thread.insights) thread.insights.unsubscribeSuggested = false;
      },
      { latency: 600 },
    );
  },
};
