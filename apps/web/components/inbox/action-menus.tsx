"use client";

import { AlarmClock, Tags } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CategoryIcon } from "@/components/common/category-chip";
import { Kbd } from "@/components/common/kbd";
import { SNOOZE_PRESETS } from "@/lib/snooze";
import type { ActionStatus, EmailType } from "@/lib/types";
import { useSettingsStore } from "@/stores/settings-store";

type Size = "sm" | "icon-sm";

export function SnoozeMenu({
  onSnooze,
  size = "sm",
  label = "Snooze",
  open,
  onOpenChange,
}: {
  onSnooze: (until: Date) => void;
  size?: Size;
  label?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size={size} aria-label={label}>
          <AlarmClock />
          {size === "sm" && label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="flex items-center justify-between">
          Remind me <Kbd>S</Kbd>
        </DropdownMenuLabel>
        {SNOOZE_PRESETS.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => onSnooze(p.resolve(new Date()))}>
            {p.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RecategorizeMenu({
  onStatus,
  onType,
  size = "sm",
}: {
  onStatus: (s: ActionStatus) => void;
  onType: (t: EmailType | null) => void;
  size?: Size;
}) {
  const categories = useSettingsStore((s) => s.categories);
  const statuses = categories.filter((c) => c.kind === "status").sort((a, b) => a.order - b.order);
  const types = categories.filter((c) => c.kind === "type").sort((a, b) => a.order - b.order);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size={size} aria-label="Change category">
          <Tags />
          {size === "sm" && "Recategorize"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>What I need to do</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {statuses.map((c) => (
              <DropdownMenuItem key={c.id} onSelect={() => onStatus(c.key as ActionStatus)}>
                <CategoryIcon category={c} />
                {c.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>What it is</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {types.map((c) => (
              <DropdownMenuItem key={c.id} onSelect={() => onType(c.key as EmailType)}>
                <CategoryIcon category={c} />
                {c.name}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onType(null)}>No type</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
