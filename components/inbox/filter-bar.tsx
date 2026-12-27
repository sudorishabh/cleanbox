"use client";

import { format, startOfDay, subDays } from "date-fns";
import { ListFilter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AccountDot } from "@/components/common/account-dot";
import { LabelChip, StatusChip, TypeChip } from "@/components/common/category-chip";
import { isEmptyFilter } from "@/lib/filters";
import { PRIORITY_META } from "@/lib/categories";
import type { PriorityLevel, ThreadFilter } from "@/lib/types";
import { useAccountStore } from "@/stores/account-store";
import { useInboxFilter } from "@/hooks/use-inbox-filter";

function NeutralChip({ children, onRemove, label }: { children: React.ReactNode; onRemove: () => void; label: string }) {
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-muted px-2 text-xs font-medium whitespace-nowrap">
      {children}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${label} filter`}
        className="-mr-0.5 rounded-sm opacity-60 hover:opacity-100 focus-visible:opacity-100"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

function without<T>(list: T[] | undefined, value: T): T[] | undefined {
  const next = list?.filter((v) => v !== value);
  return next?.length ? next : undefined;
}

function describeRange(range: NonNullable<ThreadFilter["dateRange"]>) {
  const from = range.from ? format(new Date(range.from), "MMM d") : "Any time";
  const to = range.to ? format(new Date(range.to), "MMM d") : "now";
  return `${from} – ${to}`;
}

const DATE_PRESETS = [
  { value: "any", label: "Any time", days: null },
  { value: "1", label: "Today", days: 0 },
  { value: "7", label: "Last 7 days", days: 7 },
  { value: "30", label: "Last 30 days", days: 30 },
] as const;

/** The chips that make every active filter visible, plus the extra filters menu. */
export function ActiveFilterChips() {
  const { filter, setFilter } = useInboxFilter();
  const accounts = useAccountStore((s) => s.accounts);
  const set = (patch: Partial<ThreadFilter>) => setFilter({ ...filter, ...patch });

  return (
    <>
      {filter.accountIds?.map((id) => {
        const account = accounts.find((a) => a.id === id);
        return (
          <NeutralChip key={id} label={account?.displayName ?? id} onRemove={() => set({ accountIds: without(filter.accountIds, id) })}>
            <AccountDot accountId={id} />
            {account?.displayName}
          </NeutralChip>
        );
      })}
      {filter.statuses?.map((s) => (
        <StatusChip key={s} status={s} size="md" onRemove={() => set({ statuses: without(filter.statuses, s) })} />
      ))}
      {filter.types?.map((t) => (
        <TypeChip key={t} type={t} size="md" onRemove={() => set({ types: without(filter.types, t) })} />
      ))}
      {filter.labelIds?.map((l) => (
        <LabelChip key={l} labelId={l} size="md" onRemove={() => set({ labelIds: without(filter.labelIds, l) })} />
      ))}
      {filter.priorities?.map((p) => (
        <NeutralChip key={p} label={PRIORITY_META[p].label} onRemove={() => set({ priorities: without(filter.priorities, p) })}>
          {PRIORITY_META[p].label}
        </NeutralChip>
      ))}
      {filter.vipOnly && (
        <NeutralChip label="VIP" onRemove={() => set({ vipOnly: undefined })}>
          VIP senders
        </NeutralChip>
      )}
      {filter.unreadOnly && (
        <NeutralChip label="Unread" onRemove={() => set({ unreadOnly: undefined })}>
          Unread
        </NeutralChip>
      )}
      {filter.hasAttachment && (
        <NeutralChip label="Attachment" onRemove={() => set({ hasAttachment: undefined })}>
          Has attachment
        </NeutralChip>
      )}
      {filter.from && (
        <NeutralChip label="Sender" onRemove={() => set({ from: undefined })}>
          From: {filter.from}
        </NeutralChip>
      )}
      {filter.dateRange && (
        <NeutralChip label="Date" onRemove={() => set({ dateRange: undefined })}>
          {describeRange(filter.dateRange)}
        </NeutralChip>
      )}
      {filter.query && (
        <NeutralChip label="Search" onRemove={() => set({ query: undefined })}>
          “{filter.query}”
        </NeutralChip>
      )}
    </>
  );
}

export function MoreFiltersMenu() {
  const { filter, setFilter } = useInboxFilter();
  const set = (patch: Partial<ThreadFilter>) => setFilter({ ...filter, ...patch });

  const setDate = (value: string) => {
    const preset = DATE_PRESETS.find((p) => p.value === value);
    if (!preset || preset.days === null) return set({ dateRange: undefined });
    const now = new Date();
    set({ dateRange: { from: startOfDay(subDays(now, preset.days)).toISOString() } });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground">
          <ListFilter />
          Filter
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuCheckboxItem checked={!!filter.unreadOnly} onCheckedChange={(v) => set({ unreadOnly: v || undefined })}>
          Unread
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={!!filter.vipOnly} onCheckedChange={(v) => set({ vipOnly: v || undefined })}>
          VIP senders
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={!!filter.hasAttachment}
          onCheckedChange={(v) => set({ hasAttachment: v || undefined })}
        >
          Has attachment
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Priority</DropdownMenuLabel>
        {(["high", "medium", "low"] as PriorityLevel[]).map((p) => (
          <DropdownMenuCheckboxItem
            key={p}
            checked={!!filter.priorities?.includes(p)}
            onCheckedChange={(v) =>
              set({ priorities: v ? [...(filter.priorities ?? []), p] : without(filter.priorities, p) })
            }
          >
            {PRIORITY_META[p].label}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Received</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={filter.dateRange ? "custom" : "any"} onValueChange={setDate}>
          {DATE_PRESETS.map((p) => (
            <DropdownMenuRadioItem key={p.value} value={p.value}>
              {p.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ClearFiltersButton() {
  const { filter, setFilter } = useInboxFilter();
  if (isEmptyFilter(filter)) return null;
  return (
    <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" onClick={() => setFilter({})}>
      Clear all
    </Button>
  );
}
