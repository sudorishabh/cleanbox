"use client";

import { create } from "zustand";
import type { ID } from "@/lib/types";

export type ComposerMode = "new" | "reply" | "forward" | "nudge";

export interface ComposerDraft {
  mode: ComposerMode;
  threadId?: ID;
  accountId?: ID;
  to: string;
  subject: string;
  /** Plain text or HTML to seed the editor with. */
  body: string;
  /** True when the body came from AI (shows the AI indicator). */
  aiDrafted?: boolean;
}

interface UiState {
  commandOpen: boolean;
  shortcutsOpen: boolean;
  mobileNavOpen: boolean;
  composer: ComposerDraft | null;
  setCommandOpen(open: boolean): void;
  setShortcutsOpen(open: boolean): void;
  setMobileNavOpen(open: boolean): void;
  openComposer(draft: Partial<ComposerDraft> & { mode: ComposerMode }): void;
  closeComposer(): void;
}

export const useUiStore = create<UiState>((set) => ({
  commandOpen: false,
  shortcutsOpen: false,
  mobileNavOpen: false,
  composer: null,
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setMobileNavOpen: (mobileNavOpen) => set({ mobileNavOpen }),
  openComposer: (draft) => set({ composer: { to: "", subject: "", body: "", ...draft } }),
  closeComposer: () => set({ composer: null }),
}));
