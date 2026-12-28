"use client";

import { format } from "date-fns";
import { PRIORITY_META } from "@/lib/categories";
import type { ThreadFilter } from "@/lib/types";
import { useAccountStore } from "@/stores/account-store";
import { AccountDot } from "./account-dot";
import { LabelChip, StatusChip, TypeChip } from "./category-chip";

function Neutral({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-muted px-2 text-xs font-medium whitespace-nowrap">
      {children}
    </span>
  );
}

/** Read-only chips describing a filter, e.g. the result of a natural-language search. */
export function FilterSummary({ filter }: { filter: ThreadFilter }) {
  const accounts = useAccountStore((s) => s.accounts);
  const range = filter.dateRange;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {filter.accountIds?.map((id) => (
        <Neutral key={id}>
          <AccountDot accountId={id} />
          {accounts.find((a) => a.id === id)?.displayName ?? id}
        </Neutral>
      ))}
      {filter.statuses?.map((s) => <StatusChip key={s} status={s} size="md" />)}
      {filter.types?.map((t) => <TypeChip key={t} type={t} size="md" />)}
      {filter.labelIds?.map((l) => <LabelChip key={l} labelId={l} size="md" />)}
      {filter.priorities?.map((p) => <Neutral key={p}>{PRIORITY_META[p].label}</Neutral>)}
      {filter.from && <Neutral>From: {filter.from}</Neutral>}
      {range && (
        <Neutral>
          {range.from ? format(new Date(range.from), "MMM d") : "Any time"} –{" "}
          {range.to ? format(new Date(range.to), "MMM d") : "now"}
        </Neutral>
      )}
      {filter.unreadOnly && <Neutral>Unread</Neutral>}
      {filter.vipOnly && <Neutral>VIP senders</Neutral>}
      {filter.hasAttachment && <Neutral>Has attachment</Neutral>}
      {filter.query && <Neutral>“{filter.query}”</Neutral>}
    </span>
  );
}
