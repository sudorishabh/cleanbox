"use client";

import { CircleCheck, ShieldAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useInboxStore } from "@/stores/inbox-store";
import { RecategorizeMenu, SnoozeMenu } from "./action-menus";

/** Replaces the list toolbar while emails are selected. */
export function BulkActionBar() {
  const threads = useInboxStore((s) => s.threads);
  const selectedIds = useInboxStore((s) => s.selectedIds);
  const setSelected = useInboxStore((s) => s.setSelected);
  const clearSelection = useInboxStore((s) => s.clearSelection);
  const actions = useThreadActions();
  const all = selectedIds.length === threads.length;

  return (
    <div
      role="toolbar"
      aria-label="Bulk actions"
      className="flex h-11 items-center gap-1 border-b bg-primary/[0.04] pr-2 pl-2 dark:bg-primary/10"
    >
      <div className="flex w-6 justify-center">
        <Checkbox
          checked={all ? true : "indeterminate"}
          onCheckedChange={() => setSelected(all ? [] : threads.map((t) => t.id))}
          aria-label={all ? "Deselect all" : "Select all"}
        />
      </div>
      <span className="mr-1 text-sm font-medium tabular-nums" aria-live="polite">
        {selectedIds.length} selected
      </span>
      <Button variant="ghost" size="sm" onClick={() => actions.markDone(selectedIds)}>
        <CircleCheck />
        <span className="hidden sm:inline">Done</span>
      </Button>
      <SnoozeMenu size="sm" onSnooze={(until) => actions.snooze(selectedIds, until)} />
      <RecategorizeMenu
        size="icon-sm"
        onStatus={(s) => actions.setStatus(selectedIds, s)}
        onType={(t) => actions.setType(selectedIds, t)}
      />
      <Button variant="ghost" size="icon-sm" aria-label="Mark as spam" onClick={() => actions.markSpam(selectedIds)}>
        <ShieldAlert />
      </Button>
      <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Clear selection" onClick={clearSelection}>
        <X />
      </Button>
    </div>
  );
}
