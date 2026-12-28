"use client";

import { Suspense } from "react";
import { Menu, PenSquare, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/common/kbd";
import { SAMPLE_MAIL } from "@/services";
import { useUiStore } from "@/stores/ui-store";
import { ActivityMenu } from "./activity-menu";
import { isActive, PRIMARY_NAV, SETTINGS_NAV } from "./nav-items";
import { SyncIndicator } from "./sync-indicator";

/** Reads the URL, so it renders inside Suspense. */
function PageTitle() {
  const pathname = usePathname();
  const current = [...PRIMARY_NAV, SETTINGS_NAV].find((n) => isActive(pathname, n.href));
  return <>{current?.label ?? ""}</>;
}

export function TopBar() {
  const setCommandOpen = useUiStore((s) => s.setCommandOpen);
  const setMobileNavOpen = useUiStore((s) => s.setMobileNavOpen);
  const openComposer = useUiStore((s) => s.openComposer);

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 md:px-4">
      <Button
        variant="ghost"
        size="icon"
        className="md:hidden"
        aria-label="Open navigation"
        onClick={() => setMobileNavOpen(true)}
      >
        <Menu />
      </Button>
      <h1 className="min-w-24 text-[15px] font-semibold tracking-tight">
        <Suspense fallback={null}>
          <PageTitle />
        </Suspense>
      </h1>

      <button
        type="button"
        onClick={() => setCommandOpen(true)}
        className="mx-auto hidden h-8 w-full max-w-md items-center gap-2 rounded-lg border bg-muted/50 px-3 text-sm text-muted-foreground transition-colors hover:bg-muted sm:flex"
      >
        <Search className="size-4" aria-hidden />
        <span className="truncate">Search or ask: “invoices from Amazon last month”</span>
        <Kbd className="ml-auto">Ctrl K</Kbd>
      </button>
      <Button
        variant="ghost"
        size="icon"
        className="ml-auto sm:hidden"
        aria-label="Search"
        onClick={() => setCommandOpen(true)}
      >
        <Search />
      </Button>

      <SyncIndicator />
      {!SAMPLE_MAIL && <ActivityMenu />}
      <Button size="sm" onClick={() => openComposer({ mode: "new" })} aria-label="Compose">
        <PenSquare />
        <span className="hidden sm:inline">Compose</span>
      </Button>
    </header>
  );
}
