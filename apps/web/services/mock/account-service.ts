import type { AccountService } from "../types";
import { connectedAccounts, findAccount, getDb, persistAccounts, resetDemoData } from "./db";
import { ServiceError, simulate } from "./simulate";

const SYNC_STEPS = [
  "Reading your folders",
  "Downloading recent messages",
  "Sorting by what needs you",
  "Finding meetings and follow-ups",
  "Almost done",
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const mockAccountService: AccountService = {
  list() {
    return simulate(() => connectedAccounts(), { latency: 150 });
  },

  async connect(provider) {
    const account = await simulate(
      () => {
        const db = getDb();
        const account = db.accounts.find((a) => a.provider === provider);
        if (!account) throw new ServiceError(`No demo ${provider} account is available.`);
        db.connected.add(account.id);
        account.syncState = "syncing";
        account.errorMessage = undefined;
        persistAccounts();
        return account;
      },
      { latency: 900 },
    );
    return { kind: "connected", account };
  },

  async sync(id, onProgress) {
    for (const [i, label] of SYNC_STEPS.entries()) {
      onProgress?.({ percent: Math.round((i / SYNC_STEPS.length) * 100), label });
      await wait(450 + Math.random() * 350);
    }
    onProgress?.({ percent: 100, label: "Done" });
    return simulate(
      () => {
        const account = findAccount(id);
        account.syncState = "synced";
        account.lastSyncedAt = new Date().toISOString();
        persistAccounts();
        return account;
      },
      { latency: 100 },
    );
  },

  watchSync(id, onProgress) {
    return mockAccountService.sync(id, onProgress);
  },

  async reconnect(id) {
    const account = await simulate(
      () => {
        const account = findAccount(id);
        account.syncState = "synced";
        account.errorMessage = undefined;
        account.lastSyncedAt = new Date().toISOString();
        persistAccounts();
        return account;
      },
      { latency: 1200 },
    );
    return { kind: "connected", account };
  },

  remove(id) {
    return simulate(
      () => {
        getDb().connected.delete(id);
        persistAccounts();
      },
      { latency: 300 },
    );
  },

  update(id, patch) {
    return simulate(
      () => {
        const account = Object.assign(findAccount(id), patch);
        persistAccounts();
        return account;
      },
      { latency: 150 },
    );
  },
};

/** Demo-only helpers that a real backend would not expose. */
export const mockDevTools = {
  /** Forgets every change made in the demo. The caller reloads the page so every store starts fresh. */
  resetDemoData() {
    return simulate(() => resetDemoData(), { latency: 300 });
  },

  simulateDisconnect(id: string) {
    return simulate(
      () => {
        const account = findAccount(id);
        account.syncState = "disconnected";
        account.errorMessage =
          account.provider === "outlook"
            ? "Microsoft signed you out of Outlook. Reconnect to keep your work email syncing."
            : "Google revoked access to Gmail. Reconnect to keep your consulting email syncing.";
        persistAccounts();
        return account;
      },
      { latency: 200 },
    );
  },
};
