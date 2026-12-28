"use client";

import { create } from "zustand";
import type { Account, ID } from "@/lib/types";
import { accountService } from "@/services";

interface AccountState {
  accounts: Account[];
  status: "idle" | "loading" | "ready";
  load(): Promise<Account[]>;
  upsert(account: Account): void;
  removeLocal(id: ID): void;
  reconnect(id: ID): Promise<void>;
}

export const useAccountStore = create<AccountState>((set) => ({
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

  async reconnect(id) {
    set((s) => ({
      accounts: s.accounts.map((a) => (a.id === id ? { ...a, syncState: "syncing" } : a)),
    }));
    const account = await accountService.reconnect(id);
    set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? account : a)) }));
  },
}));

/** Lookup helper for rendering account dots and names. */
export function useAccount(id: ID | undefined) {
  return useAccountStore((s) => s.accounts.find((a) => a.id === id));
}
