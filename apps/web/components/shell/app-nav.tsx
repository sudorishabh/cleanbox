"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Kbd } from "@/components/common/kbd";
import { cn } from "@/lib/utils";
import { useInboxStore } from "@/stores/inbox-store";
import { LogoMark, Wordmark } from "./logo";
import { isActive, PRIMARY_NAV, SETTINGS_NAV, type NavItem } from "./nav-items";
import { ThemeToggle } from "./theme-toggle";

function useBadge(href: string) {
  const counts = useInboxStore((s) => s.counts);
  if (!counts) return 0;
  if (href === "/inbox") return counts.byStatus.needs_reply;
  if (href === "/follow-ups") return counts.byStatus.follow_up_due;
  return 0;
}

function RailLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const active = isActive(pathname, item.href);
  const badge = useBadge(item.href);
  const Icon = item.icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          href={item.href}
          aria-label={item.label}
          aria-current={active ? "page" : undefined}
          className={cn(
            "relative flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground",
            active && "bg-sidebar-accent text-foreground",
          )}
        >
          <Icon className="size-[18px]" aria-hidden />
          {badge > 0 && (
            <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] leading-4 font-semibold text-white">
              {badge}
            </span>
          )}
        </Link>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={6}>
        {item.label}
        <Kbd className="ml-1 border-background/20 bg-background/10 text-background">{item.shortcut}</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

function RailLinks({ items, pathname }: { items: NavItem[]; pathname: string }) {
  return items.map((item) => <RailLink key={item.href} item={item} pathname={pathname} />);
}

/** Reads the URL, so it sits in Suspense; the fallback is the same rail with nothing highlighted. */
function ActiveRailLinks({ items }: { items: NavItem[] }) {
  return <RailLinks items={items} pathname={usePathname()} />;
}

function Rail({ items }: { items: NavItem[] }) {
  return (
    <Suspense fallback={<RailLinks items={items} pathname="" />}>
      <ActiveRailLinks items={items} />
    </Suspense>
  );
}

/** Slim desktop rail: the inbox needs the horizontal space for its three panes. */
export function AppRail() {
  return (
    <nav
      aria-label="Main"
      className="hidden w-14 shrink-0 flex-col items-center gap-1 border-r bg-sidebar py-3 md:flex"
    >
      <Link href="/dashboard" aria-label="Clearbox home" className="mb-3 rounded-lg">
        <LogoMark className="size-7" />
      </Link>
      <Rail items={PRIMARY_NAV} />
      <div className="mt-auto flex flex-col items-center gap-1">
        <ThemeToggle />
        <Rail items={[SETTINGS_NAV]} />
      </div>
    </nav>
  );
}

/** Full-width nav list used inside the mobile drawer. */
export function DrawerNav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Suspense fallback={<DrawerNavList pathname="" onNavigate={onNavigate} />}>
      <ActiveDrawerNav onNavigate={onNavigate} />
    </Suspense>
  );
}

function ActiveDrawerNav({ onNavigate }: { onNavigate?: () => void }) {
  return <DrawerNavList pathname={usePathname()} onNavigate={onNavigate} />;
}

function DrawerNavList({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-1 p-3">
      <Wordmark className="mb-4 px-2" />
      {[...PRIMARY_NAV, SETTINGS_NAV].map((item) => {
        const active = isActive(pathname, item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-lg px-2 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground",
              active && "bg-accent font-medium text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
