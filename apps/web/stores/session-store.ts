"use client";

import { create } from "zustand";
import { authService, type SessionUser } from "@/services";

interface SessionState {
  status: "idle" | "loading" | "signed-in" | "signed-out" | "error";
  user: SessionUser | null;
  load(): Promise<SessionUser | null>;
  signOut(): Promise<void>;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  status: "idle",
  user: null,

  async load() {
    if (get().status === "signed-in") return get().user;
    set({ status: "loading" });
    try {
      const user = await authService.getSession();
      set({ user, status: user ? "signed-in" : "signed-out" });
      return user;
    } catch {
      set({ status: "error" });
      return null;
    }
  },

  async signOut() {
    await authService.signOut();
    set({ user: null, status: "signed-out" });
  },
}));
