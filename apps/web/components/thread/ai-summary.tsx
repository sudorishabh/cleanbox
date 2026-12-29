"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { AiBadge } from "@/components/common/ai";
import { Skeleton } from "@/components/ui/skeleton";
import { useThreadAnswer } from "@/hooks/use-thread-answer";
import type { Thread } from "@/lib/types";
import { cn } from "@/lib/utils";
import { aiService, emailService } from "@/services";
import { useAiLive } from "@/stores/session-store";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";

/** Collapsible thread summary with extracted action items as checkboxes. */
export function AiSummary({ thread }: { thread: Thread }) {
  const [open, setOpen] = useState(true);
  const enabled = useSettingsStore((s) => s.settings.ai.summaries);
  const replaceThread = useInboxStore((s) => s.replaceThread);
  const aiLive = useAiLive();
  const insights = thread.insights;
  // Sample threads come with a summary; real ones ask for it when opened.
  const fetched = useThreadAnswer(thread, Boolean(enabled && aiLive && insights && insights.summary === undefined), () =>
    aiService.getSummary(thread.id),
  );
  if (!enabled || !insights) return null;
  const summary = insights.summary ?? fetched.data ?? null;
  const pending = fetched.loading || Boolean(fetched.error);
  if (!summary && !pending && insights.actionItems.length === 0) return null;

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
        <AiBadge label={summary || pending ? "Summary" : "Action items"} />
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
        {fetched.loading && (
          <div className="space-y-2" role="status" aria-label="Summarizing">
            <Skeleton className="h-4 w-full bg-ai-border/60" />
            <Skeleton className="h-4 w-4/5 bg-ai-border/60" />
          </div>
        )}
        {fetched.error && <p className="text-sm text-muted-foreground">No summary: {fetched.error}</p>}
        {summary && <p className="font-serif text-[15px] leading-relaxed">{summary}</p>}
        {insights.actionItems.length > 0 && (
          <ul className={cn("space-y-1.5", (summary || pending) && "mt-3")} aria-label="Action items">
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
