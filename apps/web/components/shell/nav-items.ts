import { CalendarDays, Inbox, KanbanSquare, LayoutDashboard, Settings, type LucideIcon } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Two-key "go to" shortcut, e.g. g then i. */
  shortcut: string;
}

export const PRIMARY_NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, shortcut: "G D" },
  { href: "/inbox", label: "Inbox", icon: Inbox, shortcut: "G I" },
  { href: "/follow-ups", label: "Follow-ups", icon: KanbanSquare, shortcut: "G F" },
  { href: "/calendar", label: "Meetings & Events", icon: CalendarDays, shortcut: "G C" },
];

export const SETTINGS_NAV: NavItem = { href: "/settings", label: "Settings", icon: Settings, shortcut: "G S" };

export function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}
