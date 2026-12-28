"use client";

import { Sparkles } from "lucide-react";
import { PRIORITY_META } from "@/lib/categories";
import type { Priority } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Three-bar signal; hover or focus shows why the AI scored it this way. */
export function PriorityIndicator({ priority, className }: { priority: Priority; className?: string }) {
  const meta = PRIORITY_META[priority.level];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${meta.label}. Why?`}
          onClick={(e) => e.stopPropagation()}
          className={cn("inline-flex h-4 shrink-0 items-end gap-[2px] rounded-sm px-0.5", meta.className, className)}
        >
          {[1, 2, 3].map((bar) => (
            <span
              key={bar}
              aria-hidden
              className={cn("w-[3px] rounded-full bg-current", bar > meta.bars && "opacity-20")}
              style={{ height: `${4 + bar * 3}px` }}
            />
          ))}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="flex-col items-start gap-1 py-2">
        <span className="flex items-center gap-1 font-medium">
          <Sparkles aria-hidden className="size-3" />
          {meta.label}: why?
        </span>
        <ul className="list-disc pl-4 text-background/80">
          {priority.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}
