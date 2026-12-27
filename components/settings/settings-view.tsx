"use client";

import { AccountsSettings } from "./accounts-settings";
import { CategoriesSettings } from "./categories-settings";
import { DemoDataSettings } from "./demo-data-settings";
import { AiSettings, AppearanceSettings, FollowUpSettings, NotificationSettings } from "./preferences-settings";
import { RulesSettings } from "./rules-settings";

const SECTIONS = [
  { id: "accounts", label: "Accounts" },
  { id: "categories", label: "Categories" },
  { id: "rules", label: "Rules" },
  { id: "follow-ups", label: "Follow-ups" },
  { id: "ai", label: "AI features" },
  { id: "notifications", label: "Notifications" },
  { id: "appearance", label: "Appearance" },
  { id: "demo-data", label: "Demo data" },
];

/** One scrolling page with a jump list; every change saves as you make it. */
export function SettingsView() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-5xl gap-10 px-4 py-6 md:px-8">
        <nav aria-label="Settings sections" className="sticky top-6 hidden h-fit w-40 shrink-0 lg:block">
          <ul className="space-y-0.5 text-sm">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="block rounded-md px-2.5 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                  {s.label}
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-4 px-2.5 text-xs text-muted-foreground">Changes save automatically in this browser.</p>
        </nav>
        <div className="min-w-0 flex-1 space-y-10 pb-16">
          <AccountsSettings />
          <CategoriesSettings />
          <RulesSettings />
          <FollowUpSettings />
          <AiSettings />
          <NotificationSettings />
          <AppearanceSettings />
          <DemoDataSettings />
        </div>
      </div>
    </div>
  );
}
