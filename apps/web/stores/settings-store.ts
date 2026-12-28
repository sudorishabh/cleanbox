"use client";

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { defaultCategories } from "@/lib/categories";
import type { ActionStatus, Category, EmailType, Rule, Settings } from "@/lib/types";
import { DEFAULT_SETTINGS, settingsService, type SettingsSnapshot } from "@/services";

interface SettingsState extends SettingsSnapshot {
  loaded: boolean;
  load(): Promise<void>;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  setCategories(categories: Category[]): Promise<void>;
  setRules(rules: Rule[]): Promise<void>;
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  const persist = async (patch: Partial<SettingsSnapshot>) => {
    set(patch);
    const { settings, categories, rules } = get();
    await settingsService.save({ settings, categories, rules });
  };

  return {
    settings: DEFAULT_SETTINGS,
    categories: defaultCategories(),
    rules: [],
    loaded: false,

    async load() {
      if (get().loaded) return;
      const snapshot = await settingsService.get();
      set({ ...snapshot, loaded: true });
    },

    updateSettings: (patch) => persist({ settings: { ...get().settings, ...patch } }),
    setCategories: (categories) => persist({ categories }),
    setRules: (rules) => persist({ rules }),
  };
});

/** Current name/color/icon for a status, type or label, honoring user edits. */
export function useCategory(kind: "status", key: ActionStatus): Category;
export function useCategory(kind: "type", key: EmailType): Category;
export function useCategory(kind: "label", key: string): Category | undefined;
export function useCategory(kind: Category["kind"], key: string): Category | undefined {
  return useSettingsStore((s) => s.categories.find((c) => c.kind === kind && c.key === key));
}

export function useLabels() {
  return useSettingsStore(useShallow((s) => s.categories.filter((c) => c.kind === "label")));
}
