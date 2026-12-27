import {
  AlarmClock,
  BellRing,
  Bookmark,
  Briefcase,
  CalendarClock,
  CircleCheck,
  Flag,
  Heart,
  Hourglass,
  Info,
  ListTodo,
  Newspaper,
  Plane,
  Receipt,
  Reply,
  ShieldAlert,
  Star,
  Tag,
  Ticket,
  type LucideIcon,
} from "lucide-react";
import type {
  AccountColor,
  ActionStatus,
  Category,
  CategoryColor,
  EmailType,
  PriorityLevel,
} from "@/lib/types";

/**
 * Single source of truth for category visuals. Every chip, dot, column and
 * calendar block reads from here so a category looks the same everywhere.
 * Class strings are written out in full so Tailwind can detect them.
 */
export interface ColorClasses {
  /** Solid swatch for dots and bars. */
  dot: string;
  /** AA-contrast foreground on the soft background. */
  text: string;
  /** Tinted background for chips and blocks. */
  soft: string;
  border: string;
}

export const COLOR_CLASSES: Record<CategoryColor, ColorClasses> = {
  rose: {
    dot: "bg-rose-500",
    text: "text-rose-700 dark:text-rose-300",
    soft: "bg-rose-50 dark:bg-rose-500/15",
    border: "border-rose-200 dark:border-rose-500/30",
  },
  amber: {
    dot: "bg-amber-500",
    text: "text-amber-800 dark:text-amber-300",
    soft: "bg-amber-50 dark:bg-amber-500/15",
    border: "border-amber-200 dark:border-amber-500/30",
  },
  orange: {
    dot: "bg-orange-500",
    text: "text-orange-800 dark:text-orange-300",
    soft: "bg-orange-50 dark:bg-orange-500/15",
    border: "border-orange-200 dark:border-orange-500/30",
  },
  violet: {
    dot: "bg-violet-500",
    text: "text-violet-700 dark:text-violet-300",
    soft: "bg-violet-50 dark:bg-violet-500/15",
    border: "border-violet-200 dark:border-violet-500/30",
  },
  sky: {
    dot: "bg-sky-500",
    text: "text-sky-800 dark:text-sky-300",
    soft: "bg-sky-50 dark:bg-sky-500/15",
    border: "border-sky-200 dark:border-sky-500/30",
  },
  emerald: {
    dot: "bg-emerald-500",
    text: "text-emerald-800 dark:text-emerald-300",
    soft: "bg-emerald-50 dark:bg-emerald-500/15",
    border: "border-emerald-200 dark:border-emerald-500/30",
  },
  blue: {
    dot: "bg-blue-500",
    text: "text-blue-700 dark:text-blue-300",
    soft: "bg-blue-50 dark:bg-blue-500/15",
    border: "border-blue-200 dark:border-blue-500/30",
  },
  indigo: {
    dot: "bg-indigo-500",
    text: "text-indigo-700 dark:text-indigo-300",
    soft: "bg-indigo-50 dark:bg-indigo-500/15",
    border: "border-indigo-200 dark:border-indigo-500/30",
  },
  teal: {
    dot: "bg-teal-500",
    text: "text-teal-800 dark:text-teal-300",
    soft: "bg-teal-50 dark:bg-teal-500/15",
    border: "border-teal-200 dark:border-teal-500/30",
  },
  cyan: {
    dot: "bg-cyan-500",
    text: "text-cyan-800 dark:text-cyan-300",
    soft: "bg-cyan-50 dark:bg-cyan-500/15",
    border: "border-cyan-200 dark:border-cyan-500/30",
  },
  lime: {
    dot: "bg-lime-500",
    text: "text-lime-800 dark:text-lime-300",
    soft: "bg-lime-50 dark:bg-lime-500/15",
    border: "border-lime-200 dark:border-lime-500/30",
  },
  pink: {
    dot: "bg-pink-500",
    text: "text-pink-700 dark:text-pink-300",
    soft: "bg-pink-50 dark:bg-pink-500/15",
    border: "border-pink-200 dark:border-pink-500/30",
  },
  zinc: {
    dot: "bg-zinc-500",
    text: "text-zinc-700 dark:text-zinc-300",
    soft: "bg-zinc-100 dark:bg-zinc-500/15",
    border: "border-zinc-200 dark:border-zinc-500/30",
  },
};

/** Icons a category may use. Custom labels pick from this set. */
export const CATEGORY_ICONS: Record<string, LucideIcon> = {
  reply: Reply,
  hourglass: Hourglass,
  "alarm-clock": AlarmClock,
  "bell-ring": BellRing,
  info: Info,
  "circle-check": CircleCheck,
  "calendar-clock": CalendarClock,
  ticket: Ticket,
  "list-todo": ListTodo,
  newspaper: Newspaper,
  receipt: Receipt,
  tag: Tag,
  "shield-alert": ShieldAlert,
  bookmark: Bookmark,
  briefcase: Briefcase,
  flag: Flag,
  heart: Heart,
  plane: Plane,
  star: Star,
};

export function getIcon(name: string): LucideIcon {
  return CATEGORY_ICONS[name] ?? Bookmark;
}

interface CategoryDefault {
  name: string;
  /** Short description used in tooltips and empty states. */
  description: string;
  color: CategoryColor;
  icon: string;
}

export const STATUS_DEFAULTS: Record<ActionStatus, CategoryDefault> = {
  needs_reply: {
    name: "Needs Reply",
    description: "Someone is waiting on you",
    color: "rose",
    icon: "reply",
  },
  waiting: {
    name: "Waiting on Others",
    description: "You sent it and no one has replied yet",
    color: "amber",
    icon: "hourglass",
  },
  follow_up_due: {
    name: "Follow-up Due",
    description: "No reply after a few days, time for a nudge",
    color: "orange",
    icon: "alarm-clock",
  },
  reminder: {
    name: "Reminders",
    description: "Emails you snoozed or set a reminder on",
    color: "violet",
    icon: "bell-ring",
  },
  fyi: {
    name: "FYI",
    description: "Worth knowing, nothing to do",
    color: "sky",
    icon: "info",
  },
  done: {
    name: "Done",
    description: "Handled and out of the way",
    color: "emerald",
    icon: "circle-check",
  },
};

export const TYPE_DEFAULTS: Record<EmailType, CategoryDefault> = {
  meeting: {
    name: "Meetings",
    description: "Invites, reschedules and cancellations",
    color: "blue",
    icon: "calendar-clock",
  },
  event: {
    name: "Events",
    description: "Webinars, conferences and deadlines",
    color: "indigo",
    icon: "ticket",
  },
  task: {
    name: "Tasks & Requests",
    description: "Someone asked you to do something",
    color: "teal",
    icon: "list-todo",
  },
  newsletter: {
    name: "Newsletters",
    description: "Subscriptions and digests",
    color: "cyan",
    icon: "newspaper",
  },
  receipt: {
    name: "Receipts & Invoices",
    description: "Orders, bills and payments",
    color: "lime",
    icon: "receipt",
  },
  promotion: {
    name: "Promotions",
    description: "Sales and marketing",
    color: "pink",
    icon: "tag",
  },
  spam: {
    name: "Spam",
    description: "Junk and suspicious mail",
    color: "zinc",
    icon: "shield-alert",
  },
};

/** Builds the default category list; settings may rename or recolor entries later. */
export function defaultCategories(): Category[] {
  const statuses = Object.entries(STATUS_DEFAULTS).map(([key, d], i) => ({
    id: `status:${key}`,
    kind: "status" as const,
    key,
    name: d.name,
    color: d.color,
    icon: d.icon,
    system: true,
    order: i,
  }));
  const types = Object.entries(TYPE_DEFAULTS).map(([key, d], i) => ({
    id: `type:${key}`,
    kind: "type" as const,
    key,
    name: d.name,
    color: d.color,
    icon: d.icon,
    system: true,
    order: i,
  }));
  return [...statuses, ...types];
}

export const ACCOUNT_COLOR_CLASSES: Record<AccountColor, { dot: string; ring: string; label: string }> = {
  coral: { dot: "bg-[#f0705a]", ring: "ring-[#f0705a]/40", label: "Coral" },
  blue: { dot: "bg-[#3b82f6]", ring: "ring-[#3b82f6]/40", label: "Blue" },
  violet: { dot: "bg-[#8b5cf6]", ring: "ring-[#8b5cf6]/40", label: "Violet" },
  teal: { dot: "bg-[#14b8a6]", ring: "ring-[#14b8a6]/40", label: "Teal" },
  amber: { dot: "bg-[#f59e0b]", ring: "ring-[#f59e0b]/40", label: "Amber" },
  pink: { dot: "bg-[#ec4899]", ring: "ring-[#ec4899]/40", label: "Pink" },
};

export const PRIORITY_META: Record<PriorityLevel, { label: string; bars: number; className: string }> = {
  high: { label: "High priority", bars: 3, className: "text-rose-600 dark:text-rose-400" },
  medium: { label: "Medium priority", bars: 2, className: "text-amber-600 dark:text-amber-400" },
  low: { label: "Low priority", bars: 1, className: "text-muted-foreground" },
};
