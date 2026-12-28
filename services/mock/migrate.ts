import { buildLabels } from "@/lib/mock/build";
import type { Category } from "@/lib/types";

/**
 * Version of the mock dataset. Bump it whenever thread ids, account ids or
 * built-in labels change, and describe the upgrade in `migrate` below.
 */
const DATA_VERSION = 2;
const VERSION_KEY = "clearbox:data-version";

/** v2 replaced the personal Gmail inbox with a consulting practice. */
const RENAMED_ACCOUNTS: Record<string, string> = { "acc-personal": "acc-consulting" };
const REMOVED_LABELS = new Set(["label:lbl-home"]);

function readJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function migrate() {
  // Accounts: keep what's connected, under the new ids. A renamed account
  // starts from its new defaults so "Personal" doesn't outlive its data;
  // edits to other accounts are kept.
  const accounts = readJson<{ connected: string[]; overrides?: Record<string, unknown> }>("clearbox:accounts");
  if (accounts) {
    const connected = [...new Set(accounts.connected.map((id) => RENAMED_ACCOUNTS[id] ?? id))];
    const overrides = Object.fromEntries(
      Object.entries(accounts.overrides ?? {}).filter(([id]) => !(id in RENAMED_ACCOUNTS)),
    );
    window.localStorage.setItem("clearbox:accounts", JSON.stringify({ connected, overrides }));
  }

  // Saved email state points at thread ids that no longer exist.
  window.localStorage.removeItem("clearbox:threads");

  // Settings: keep preferences and the user's own labels; swap retired built-in labels for the new ones.
  const settings = readJson<{ categories: Category[] }>("clearbox:settings");
  if (settings) {
    const kept = settings.categories.filter((c) => !REMOVED_LABELS.has(c.id));
    const missing = buildLabels().filter((l) => !kept.some((c) => c.id === l.id));
    window.localStorage.setItem("clearbox:settings", JSON.stringify({ ...settings, categories: [...kept, ...missing] }));
  }
}

/** Upgrades demo data saved by an older version of the app. Safe to call often. */
export function migrateDemoStorage() {
  if (typeof window === "undefined") return;
  const saved = Number(window.localStorage.getItem(VERSION_KEY) ?? 0);
  if (saved >= DATA_VERSION) return;
  // Only upgrade browsers that already used the demo; first visits have nothing to migrate.
  if (window.localStorage.getItem("clearbox:accounts") || window.localStorage.getItem("clearbox:settings")) migrate();
  window.localStorage.setItem(VERSION_KEY, String(DATA_VERSION));
}
