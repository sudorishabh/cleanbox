import { buildSeed, type Seed } from "@/lib/mock/build";
import type { Account, ID, Thread } from "@/lib/types";

const ACCOUNTS_KEY = "clearbox:accounts";

type AccountOverrides = Pick<Account, "color" | "displayName" | "syncState" | "errorMessage">;

interface PersistedAccounts {
  connected: ID[];
  overrides: Record<ID, AccountOverrides>;
}

interface MockDb extends Seed {
  connected: Set<ID>;
}

let db: MockDb | null = null;

function readPersisted(): PersistedAccounts {
  if (typeof window === "undefined") return { connected: [], overrides: {} };
  try {
    const raw = window.localStorage.getItem(ACCOUNTS_KEY);
    return raw ? (JSON.parse(raw) as PersistedAccounts) : { connected: [], overrides: {} };
  } catch {
    return { connected: [], overrides: {} };
  }
}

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

/**
 * In-memory mock database, built on first use so every date is relative to
 * the moment the app loads. Thread changes last until the page reloads.
 */
export function getDb(): MockDb {
  if (!db) {
    const seed = buildSeed(new Date());
    const persisted = readPersisted();
    for (const account of seed.accounts) Object.assign(account, persisted.overrides[account.id]);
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
