"use client";

import { Menu, PenSquare, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/common/kbd";
import { useUiStore } from "@/stores/ui-store";
import { isActive, PRIMARY_NAV, SETTINGS_NAV } from "./nav-items";
import { SyncIndicator } from "./sync-indicator";

export function TopBar() {
  const pathname = usePathname();
  const setCommandOpen = useUiStore((s) => s.setCommandOpen);
  const setMobileNavOpen = useUiStore((s) => s.setMobileNavOpen);
  const openComposer = useUiStore((s) => s.openComposer);
  const current = [...PRIMARY_NAV, SETTINGS_NAV].find((n) => isActive(pathname, n.href));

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
      <h1 className="text-[15px] font-semibold tracking-tight">{current?.label ?? ""}</h1>

      <button
        type="button"
        onClick={() => setCommandOpen(true)}
        className="mx-auto flex h-8 w-full max-w-md items-center gap-2 rounded-lg border bg-muted/50 px-3 text-sm text-muted-foreground transition-colors hover:bg-muted"
      >
        <Search className="size-4" aria-hidden />
        <span className="truncate">Search or ask: “invoices from Amazon last month”</span>
        <Kbd className="ml-auto hidden sm:inline-flex">Ctrl K</Kbd>
      </button>

      <SyncIndicator />
      <Button size="sm" onClick={() => openComposer({ mode: "new" })} aria-label="Compose">
        <PenSquare />
        <span className="hidden sm:inline">Compose</span>
      </Button>
    </header>
  );
}
