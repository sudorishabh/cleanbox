"use client";

import { create } from "zustand";
import type { Account, ID } from "@/lib/types";
import { accountService, type ConnectReturn } from "@/services";

interface AccountState {
  accounts: Account[];
  status: "idle" | "loading" | "ready";
  load(): Promise<Account[]>;
  upsert(account: Account): void;
  removeLocal(id: ID): void;
  /**
   * Restores a broken account. Resolves "redirecting" when the browser is off to the
   * provider's consent screen, which returns to `returnTo`.
   */
  reconnect(id: ID, returnTo?: ConnectReturn): Promise<"reconnected" | "redirecting">;
}

export const useAccountStore = create<AccountState>((set, get) => ({
  accounts: [],
  status: "idle",

  async load() {
    set((s) => ({ status: s.status === "ready" ? "ready" : "loading" }));
    const accounts = await accountService.list();
    set({ accounts, status: "ready" });
    return accounts;
  },

  upsert(account) {
    set((s) => ({
      accounts: s.accounts.some((a) => a.id === account.id)
        ? s.accounts.map((a) => (a.id === account.id ? account : a))
        : [...s.accounts, account],
    }));
  },

  removeLocal(id) {
    set((s) => ({ accounts: s.accounts.filter((a) => a.id !== id) }));
  },

  async reconnect(id, returnTo) {
    const before = get().accounts.find((a) => a.id === id);
    set((s) => ({
      accounts: s.accounts.map((a) => (a.id === id ? { ...a, syncState: "syncing" } : a)),
    }));
    const replace = (account: Account) => set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? account : a)) }));
    try {
      // A sync that failed only needs another try; lost access needs the consent screen again.
      if (before?.syncState === "error") {
        replace(await accountService.sync(id));
        return "reconnected";
      }
      const result = await accountService.reconnect(id, returnTo);
      if (result.kind === "redirect") {
        window.location.assign(result.url);
        return "redirecting";
      }
      replace(result.account);
      return "reconnected";
    } catch (error) {
      if (before) replace(before);
      throw error;
    }
  },
}));

/** Lookup helper for rendering account dots and names. */
export function useAccount(id: ID | undefined) {
  return useAccountStore((s) => s.accounts.find((a) => a.id === id));
}
