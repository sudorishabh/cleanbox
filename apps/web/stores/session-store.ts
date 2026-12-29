"use client";

import { create } from "zustand";
import { authService, type SessionUser } from "@/services";

interface SessionState {
  status: "idle" | "loading" | "signed-in" | "signed-out" | "error";
  user: SessionUser | null;
  load(): Promise<SessionUser | null>;
  /** Fetches the session again, e.g. after a sign-in method was linked. */
  reload(): Promise<void>;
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

  async reload() {
    try {
      const user = await authService.getSession();
      set({ user, status: user ? "signed-in" : "signed-out" });
    } catch {
      // Keep what's shown; the next page load tries again.
    }
  },

  async signOut() {
    await authService.signOut();
    set({ user: null, status: "signed-out" });
  },
}));

/** True when the server runs AI features (it has an OpenAI key); always true in the demo. */
export const useAiLive = () => useSessionStore((s) => Boolean(s.user?.features.ai));
