"use client";

import { create } from "zustand";
import { matchesFilter } from "@/lib/filters";
import type { Counts, ID, Thread, ThreadFilter, ThreadPatch } from "@/lib/types";
import { emailService } from "@/services";

type LoadStatus = "idle" | "loading" | "ready" | "error";

interface InboxState {
  filter: ThreadFilter;
  threads: Thread[];
  status: LoadStatus;
  error: string | null;
  counts: Counts | null;
  /** The thread open in the reading pane. */
  activeThread: Thread | null;
  activeStatus: LoadStatus;
  /** Keyboard cursor in the list (j/k). */
  focusedId: ID | null;
  /** Bulk selection. */
  selectedIds: ID[];

  loadThreads(filter: ThreadFilter, options?: { silent?: boolean }): Promise<void>;
  refreshCounts(): Promise<void>;
  openThread(id: ID | null): Promise<void>;
  /**
   * Optimistically applies a patch, then persists it. Returns snapshots of the
   * threads as they were, so the caller can offer Undo.
   */
  applyAction(ids: ID[], patch: ThreadPatch, options?: { keepInList?: boolean }): Promise<Thread[]>;
  undo(snapshots: Thread[]): Promise<void>;
  replaceThread(thread: Thread): void;
  setFocused(id: ID | null): void;
  toggleSelected(id: ID): void;
  setSelected(ids: ID[]): void;
  clearSelection(): void;
}

let requestId = 0;

function patchThread(thread: Thread, patch: ThreadPatch): Thread {
  const { priorityLevel, ...rest } = patch;
  return {
    ...thread,
    ...rest,
    priority: priorityLevel ? { ...thread.priority, level: priorityLevel, reasons: ["Set by you"] } : thread.priority,
  };
}

export const useInboxStore = create<InboxState>((set, get) => ({
  filter: {},
  threads: [],
  status: "idle",
  error: null,
  counts: null,
  activeThread: null,
  activeStatus: "idle",
  focusedId: null,
  selectedIds: [],

  async loadThreads(filter, options) {
    const id = ++requestId;
    set({ filter, ...(options?.silent ? {} : { status: "loading", error: null }) });
    try {
      const threads = await emailService.getThreads(filter);
      if (id !== requestId) return;
      const visible = new Set(threads.map((t) => t.id));
      set((s) => ({
        threads,
        status: "ready",
        selectedIds: s.selectedIds.filter((x) => visible.has(x)),
        focusedId: s.focusedId && visible.has(s.focusedId) ? s.focusedId : (threads[0]?.id ?? null),
      }));
    } catch (e) {
      if (id !== requestId) return;
      set({ status: "error", error: e instanceof Error ? e.message : "Something went wrong." });
    }
  },

  async refreshCounts() {
    set({ counts: await emailService.getCounts() });
  },

  async openThread(id) {
    if (!id) {
      set({ activeThread: null, activeStatus: "idle" });
      return;
    }
    const cached = get().threads.find((t) => t.id === id) ?? null;
    set({ activeThread: cached, activeStatus: cached ? "ready" : "loading", focusedId: id });
    const thread = await emailService.getThread(id);
    if (get().focusedId !== id && get().activeThread?.id !== id) return;
    set({ activeThread: thread, activeStatus: thread ? "ready" : "error" });
    if (thread?.unread) void get().applyAction([id], { unread: false }, { keepInList: true });
  },

  async applyAction(ids, patch, options) {
    const { threads, activeThread, filter } = get();
    const idSet = new Set(ids);
    const snapshots = threads.filter((t) => idSet.has(t.id));
    if (activeThread && idSet.has(activeThread.id) && !snapshots.some((t) => t.id === activeThread.id)) {
      snapshots.push(activeThread);
    }

    set((s) => ({
      threads: s.threads
        .map((t) => (idSet.has(t.id) ? patchThread(t, patch) : t))
        .filter((t) => options?.keepInList || !idSet.has(t.id) || matchesFilter(t, filter)),
      activeThread: s.activeThread && idSet.has(s.activeThread.id) ? patchThread(s.activeThread, patch) : s.activeThread,
      selectedIds: s.selectedIds.filter((x) => !idSet.has(x)),
    }));

    await emailService.updateThreads(ids, patch);
    void get().refreshCounts();
    return snapshots;
  },

  async undo(snapshots) {
    await emailService.restoreThreads(snapshots);
    const active = get().activeThread;
    const restoredActive = active && snapshots.find((s) => s.id === active.id);
    if (restoredActive) set({ activeThread: restoredActive });
    await Promise.all([get().loadThreads(get().filter, { silent: true }), get().refreshCounts()]);
  },

  replaceThread(thread) {
    set((s) => ({
      threads: s.threads.map((t) => (t.id === thread.id ? thread : t)).filter((t) => matchesFilter(t, s.filter)),
      activeThread: s.activeThread?.id === thread.id ? thread : s.activeThread,
    }));
    void get().refreshCounts();
  },

  setFocused: (id) => set({ focusedId: id }),
  toggleSelected: (id) =>
    set((s) => ({
      selectedIds: s.selectedIds.includes(id) ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id],
    })),
  setSelected: (ids) => set({ selectedIds: ids }),
  clearSelection: () => set({ selectedIds: [] }),
}));
