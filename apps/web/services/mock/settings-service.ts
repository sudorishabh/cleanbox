import { defaultCategories } from "@/lib/categories";
import { buildLabels } from "@/lib/mock/build";
import type { Settings } from "@/lib/types";
import type { SettingsService, SettingsSnapshot } from "../types";
import { migrateDemoStorage } from "./migrate";
import { simulate } from "./simulate";

const SETTINGS_KEY = "clearbox:settings";

export const DEFAULT_SETTINGS: Settings = {
  defaultFollowUpDays: 3,
  ai: {
    autoCategorize: true,
    priorityScoring: true,
    summaries: true,
    smartReplies: true,
    followUpDetection: true,
    meetingExtraction: true,
    unsubscribeSuggestions: true,
    dailyBriefing: true,
    replyTone: "concise",
  },
  notifications: { needsReply: true, followUpDue: true, meetingChanges: true, dailyDigest: false },
  theme: "system",
};

function defaults(): SettingsSnapshot {
  return {
    settings: DEFAULT_SETTINGS,
    categories: [...defaultCategories(), ...buildLabels()],
    rules: [
      {
        id: "rule-amazon",
        enabled: true,
        when: { field: "domain", op: "equals", value: "amazon.com" },
        then: { setType: "receipt" },
      },
      {
        id: "rule-priya",
        enabled: true,
        when: { field: "from", op: "equals", value: "priya.shah@northwindlabs.co" },
        then: { setPriority: "high" },
      },
      {
        id: "rule-atlas",
        enabled: false,
        when: { field: "subject", op: "contains", value: "Atlas" },
        then: { addLabelId: "lbl-atlas" },
      },
    ],
  };
}

/** Settings are user preferences, so the mock keeps them in localStorage. */
export const mockSettingsService: SettingsService = {
  get() {
    return simulate(
      () => {
        migrateDemoStorage();
        const raw = typeof window !== "undefined" ? window.localStorage.getItem(SETTINGS_KEY) : null;
        if (!raw) return defaults();
        try {
          const saved = JSON.parse(raw) as SettingsSnapshot;
          return { ...saved, settings: { ...DEFAULT_SETTINGS, ...saved.settings } };
        } catch {
          return defaults();
        }
      },
      { latency: 100 },
    );
  },

  save(snapshot) {
    return simulate(
      () => {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(snapshot));
        return snapshot;
      },
      { latency: 250 },
    );
  },
};
