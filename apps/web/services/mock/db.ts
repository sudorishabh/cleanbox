import { buildSeed, type Seed } from "@/lib/mock/build";
import type { Account, ID, Thread } from "@/lib/types";
import { migrateDemoStorage } from "./migrate";

const ACCOUNTS_KEY = "clearbox:accounts";
const THREADS_KEY = "clearbox:threads";
/** Everything the demo keeps in localStorage; Reset clears all of it. */
const DEMO_KEYS = [ACCOUNTS_KEY, THREADS_KEY, "clearbox:settings"];

type AccountOverrides = Pick<Account, "color" | "displayName" | "syncState" | "errorMessage">;

interface PersistedAccounts {
  connected: ID[];
  overrides: Record<ID, AccountOverrides>;
}

/**
 * The parts of a thread the user can change. Only these are saved, on top of
 * a freshly built seed, so dates stay relative to today after a reload.
 */
type ThreadState = Pick<Thread, "status" | "type" | "unread" | "snoozedUntil" | "reminderNote"> & {
  /** The user confirmed or corrected the AI's category. */
  categoryConfirmed?: boolean;
};

interface MockDb extends Seed {
  connected: Set<ID>;
}

let db: MockDb | null = null;

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const readPersisted = () => readJson<PersistedAccounts>(ACCOUNTS_KEY, { connected: [], overrides: {} });

/** Keeps connected accounts and their settings across reloads (mock only). */
export function persistAccounts() {
  const { accounts, connected } = getDb();
  const overrides = Object.fromEntries(
    accounts.map((a) => [
      a.id,
      { color: a.color, displayName: a.displayName, syncState: a.syncState, errorMessage: a.errorMessage },
    ]),
  );
  window.localStorage.setItem(ACCOUNTS_KEY, JSON.stringify({ connected: [...connected], overrides }));
}

/** Saves the user-editable state of these threads (mock only). */
export function persistThreads(ids: ID[]) {
  const saved = readJson<Record<ID, ThreadState>>(THREADS_KEY, {});
  for (const id of ids) {
    const t = getDb().threads.find((x) => x.id === id);
    if (!t) continue;
    saved[id] = {
      status: t.status,
      type: t.type,
      unread: t.unread,
      snoozedUntil: t.snoozedUntil,
      reminderNote: t.reminderNote,
      categoryConfirmed: t.insights?.categoryConfidence === 1 || undefined,
    };
  }
  window.localStorage.setItem(THREADS_KEY, JSON.stringify(saved));
}

function applySavedThreads(threads: Thread[]) {
  const saved = readJson<Record<ID, ThreadState>>(THREADS_KEY, {});
  for (const thread of threads) {
    const state = saved[thread.id];
    if (!state) continue;
    const { categoryConfirmed, ...fields } = state;
    // JSON drops undefined, so clear snooze fields explicitly when they weren't saved.
    Object.assign(thread, { snoozedUntil: undefined, reminderNote: undefined }, fields);
    if (categoryConfirmed && thread.insights) thread.insights.categoryConfidence = 1;
  }
}

/** Clears every saved demo change: email state, settings and account edits. Accounts stay connected. */
export function resetDemoData() {
  const { connected } = readPersisted();
  for (const key of DEMO_KEYS) window.localStorage.removeItem(key);
  window.localStorage.setItem(ACCOUNTS_KEY, JSON.stringify({ connected, overrides: {} }));
  db = null;
}

/**
 * In-memory mock database, built on first use so every date is relative to
 * the moment the app loads. User changes to threads are saved to localStorage
 * and laid back over the seed here.
 */
export function getDb(): MockDb {
  if (!db) {
    migrateDemoStorage();
    const seed = buildSeed(new Date());
    const persisted = readPersisted();
    for (const account of seed.accounts) Object.assign(account, persisted.overrides[account.id]);
    applySavedThreads(seed.threads);
    db = { ...seed, connected: new Set(persisted.connected) };
  }
  return db;
}

export function connectedAccounts(): Account[] {
  const { accounts, connected } = getDb();
  return accounts.filter((a) => connected.has(a.id));
}

/** Threads belonging to connected accounts. */
export function visibleThreads(): Thread[] {
  const { threads, connected } = getDb();
  return threads.filter((t) => connected.has(t.accountId));
}

export function findThread(id: ID): Thread {
  const thread = getDb().threads.find((t) => t.id === id);
  if (!thread) throw new Error(`Thread ${id} not found`);
  return thread;
}

export function findAccount(id: ID): Account {
  const account = getDb().accounts.find((a) => a.id === id);
  if (!account) throw new Error(`Account ${id} not found`);
  return account;
}
