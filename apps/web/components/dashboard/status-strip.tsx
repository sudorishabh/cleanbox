"use client";

import Link from "next/link";
import { COLOR_CLASSES } from "@/lib/categories";
import { ACTION_STATUSES } from "@/lib/types";
import { cn } from "@/lib/utils";
import { IconByName } from "@/components/common/icon-by-name";
import { Skeleton } from "@/components/ui/skeleton";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";

/** One strip, six cells: every action status with its count, each a link into the inbox. */
export function StatusStrip() {
  const counts = useInboxStore((s) => s.counts);
  const categories = useSettingsStore((s) => s.categories);

  return (
    <nav aria-label="Emails by action" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-3 lg:grid-cols-6">
      {ACTION_STATUSES.map((status) => {
        const category = categories.find((c) => c.kind === "status" && c.key === status);
        if (!category) return null;
        const colors = COLOR_CLASSES[category.color];
        const count = counts?.byStatus[status];
        return (
          <Link
            key={status}
            href={`/inbox?status=${status}`}
            className="flex flex-col gap-3 bg-background p-4 transition-colors hover:bg-accent"
          >
            <span className={cn("flex items-center gap-1.5 text-xs font-medium", colors.text)}>
              <IconByName name={category.icon} aria-hidden className="size-3.5" />
              {category.name}
            </span>
            {count === undefined ? (
              <Skeleton className="h-8 w-10" />
            ) : (
              <span className={cn("text-3xl font-semibold tracking-tight tabular-nums", count === 0 && "text-muted-foreground")}>
                {count}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
