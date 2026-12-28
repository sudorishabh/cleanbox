import type { Account } from "@/lib/types";
import { ServiceError } from "../mock/simulate";
import type { AccountService, SyncProgress } from "../types";
import { apiFetch } from "./client";

/** Sync progress is polled until the event stream arrives in Milestone 3. */
const POLL_MS = 1500;
/** A first sync of a large mailbox takes minutes; stop watching (not syncing) after this. */
const WATCH_LIMIT_MS = 30 * 60 * 1000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function watch(id: string, onProgress?: (p: SyncProgress) => void): Promise<Account> {
  const started = Date.now();
  for (;;) {
    const account = (await apiAccountService.list()).find((a) => a.id === id);
    if (!account) throw new ServiceError("That account isn't connected any more.");
    if (account.syncState !== "syncing" || Date.now() - started > WATCH_LIMIT_MS) {
      if (account.syncState === "synced") onProgress?.({ percent: 100, label: "Done" });
      return account;
    }
    onProgress?.(account.syncProgress ?? { percent: 0, label: "Syncing" });
    await wait(POLL_MS);
  }
}

export const apiAccountService: AccountService = {
  list() {
    return apiFetch<Account[]>("/mailboxes");
  },

  async connect(provider, returnTo = "/onboarding") {
    const { authorizeUrl } = await apiFetch<{ authorizeUrl: string }>("/mailboxes/connect", {
      method: "POST",
      body: JSON.stringify({ provider, returnTo }),
    });
    return { kind: "redirect", url: authorizeUrl };
  },

  async sync(id, onProgress) {
    await apiFetch<Account>(`/mailboxes/${id}/sync`, { method: "POST" });
    return watch(id, onProgress);
  },

  watchSync: watch,

  async reconnect(id, returnTo = "/settings") {
    const { authorizeUrl } = await apiFetch<{ authorizeUrl: string }>(`/mailboxes/${id}/reconnect`, {
      method: "POST",
      body: JSON.stringify({ returnTo }),
    });
    return { kind: "redirect", url: authorizeUrl };
  },

  async remove(id) {
    await apiFetch<void>(`/mailboxes/${id}`, { method: "DELETE" });
  },

  update(id, patch) {
    return apiFetch<Account>(`/mailboxes/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
  },
};
