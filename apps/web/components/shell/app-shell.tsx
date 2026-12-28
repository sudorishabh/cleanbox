"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { CommandPalette } from "@/components/command/command-palette";
import { GlobalHotkeys } from "@/components/command/global-hotkeys";
import { ShortcutsDialog } from "@/components/command/shortcuts-dialog";
import { Composer } from "@/components/composer/composer";
import { useLiveUpdates } from "@/hooks/use-live-updates";
import { useAccountStore } from "@/stores/account-store";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";
import { AccountBanner } from "./account-banner";
import { AppRail, DrawerNav } from "./app-nav";
import { DemoDataBanner } from "./demo-data-banner";
import { LogoMark } from "./logo";
import { TopBar } from "./top-bar";

function ShellLoading() {
  return (
    <div role="status" aria-label="Loading your inboxes" className="flex flex-1 items-center justify-center">
      <LogoMark className="size-8 animate-pulse" />
    </div>
  );
}

/** Follows server changes while the workspace is open (nothing arrives with sample mail). */
function LiveUpdates() {
  useLiveUpdates();
  return null;
}

/** Workspace chrome: rail, top bar, account banners and the mobile drawer. */
export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const accounts = useAccountStore((s) => s.accounts);
  const status = useAccountStore((s) => s.status);
  const loadAccounts = useAccountStore((s) => s.load);
  const loadSettings = useSettingsStore((s) => s.load);
  const refreshCounts = useInboxStore((s) => s.refreshCounts);
  const mobileNavOpen = useUiStore((s) => s.mobileNavOpen);
  const setMobileNavOpen = useUiStore((s) => s.setMobileNavOpen);

  useEffect(() => {
    void loadSettings();
    void loadAccounts().then((list) => {
      if (list.length === 0) router.replace("/onboarding");
      else void refreshCounts();
    });
  }, [loadAccounts, loadSettings, refreshCounts, router]);

  const ready = status === "ready" && accounts.length > 0;

  return (
    <div className="flex h-svh overflow-hidden">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 focus:not-sr-only focus:absolute focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <AppRail />
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-72 p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <DrawerNav onNavigate={() => setMobileNavOpen(false)} />
        </SheetContent>
      </Sheet>
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <DemoDataBanner />
        <AccountBanner />
        <main id="main" className="flex min-h-0 flex-1 flex-col">
          {ready ? children : <ShellLoading />}
        </main>
      </div>
      {ready && (
        <>
          <Composer />
          <CommandPalette />
          <ShortcutsDialog />
          <GlobalHotkeys />
          <LiveUpdates />
        </>
      )}
    </div>
  );
}
