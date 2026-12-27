"use client";

import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { isEmptyFilter } from "@/lib/filters";
import { useInboxFilter } from "@/hooks/use-inbox-filter";
import { useInboxStore } from "@/stores/inbox-store";
import { ActiveFilterChips, ClearFiltersButton, MoreFiltersMenu } from "./filter-bar";

export function ListToolbar({ onOpenFilters }: { onOpenFilters: () => void }) {
  const { filter } = useInboxFilter();
  const threads = useInboxStore((s) => s.threads);
  const status = useInboxStore((s) => s.status);
  const selectedIds = useInboxStore((s) => s.selectedIds);
  const setSelected = useInboxStore((s) => s.setSelected);

  const all = threads.length > 0 && selectedIds.length === threads.length;
  const some = selectedIds.length > 0 && !all;

  return (
    <div className="border-b">
      <div className="flex h-11 items-center gap-1 pr-2 pl-2">
        <div className="flex w-6 justify-center">
          <Checkbox
            checked={all ? true : some ? "indeterminate" : false}
            onCheckedChange={() => setSelected(all ? [] : threads.map((t) => t.id))}
            aria-label={all ? "Deselect all" : "Select all"}
            disabled={!threads.length}
          />
        </div>
        <Button variant="ghost" size="sm" className="text-muted-foreground lg:hidden" onClick={onOpenFilters}>
          <SlidersHorizontal />
          Views
        </Button>
        <MoreFiltersMenu />
        <span className="ml-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {status === "ready" && `${threads.length} ${threads.length === 1 ? "email" : "emails"}`}
        </span>
      </div>
      {!isEmptyFilter(filter) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5">
          <ActiveFilterChips />
          <ClearFiltersButton />
        </div>
      )}
    </div>
  );
}
