"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { AiBadge } from "@/components/common/ai";
import type { Thread } from "@/lib/types";
import { cn } from "@/lib/utils";
import { emailService } from "@/services";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";

/** Collapsible thread summary with extracted action items as checkboxes. */
export function AiSummary({ thread }: { thread: Thread }) {
  const [open, setOpen] = useState(true);
  const enabled = useSettingsStore((s) => s.settings.ai.summaries);
  const replaceThread = useInboxStore((s) => s.replaceThread);
  const insights = thread.insights;
  // With real mail there are action items now; summaries arrive in Milestone 5.
  if (!enabled || !insights || (!insights.summary && insights.actionItems.length === 0)) return null;

  const toggleItem = (itemId: string, done: boolean) => {
    replaceThread({
      ...thread,
      insights: {
        ...insights,
        actionItems: insights.actionItems.map((a) => (a.id === itemId ? { ...a, done } : a)),
      },
    });
    void emailService.setActionItem(thread.id, itemId, done);
  };

  const remaining = insights.actionItems.filter((a) => !a.done).length;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border border-ai-border bg-ai-surface">
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-lg px-3.5 py-2.5 text-left">
        <AiBadge label={insights.summary ? "Summary" : "Action items"} />
        {insights.actionItems.length > 0 && (
          <span className="text-xs text-muted-foreground">
            · {remaining ? `${remaining} to do` : "All done"}
          </span>
        )}
        <ChevronDown
          aria-hidden
          className={cn("ml-auto size-4 text-muted-foreground transition-transform", !open && "-rotate-90")}
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3.5 pb-3.5">
        {insights.summary && <p className="font-serif text-[15px] leading-relaxed">{insights.summary}</p>}
        {insights.actionItems.length > 0 && (
          <ul className={cn("space-y-1.5", insights.summary && "mt-3")} aria-label="Action items">
            {insights.actionItems.map((item) => (
              <li key={item.id} className="flex items-start gap-2.5">
                <Checkbox
                  id={item.id}
                  checked={item.done}
                  onCheckedChange={(v) => toggleItem(item.id, v === true)}
                  className="mt-0.5"
                />
                <label
                  htmlFor={item.id}
                  className={cn("text-sm", item.done && "text-muted-foreground line-through")}
                >
                  {item.text}
                </label>
              </li>
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
