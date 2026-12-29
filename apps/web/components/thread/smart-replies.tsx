"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AiBadge } from "@/components/common/ai";
import { useThreadAnswer } from "@/hooks/use-thread-answer";
import { replyDraft } from "@/lib/compose";
import type { Thread } from "@/lib/types";
import { aiService } from "@/services";
import { useAiLive } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";

/** Three one-tap replies plus a full AI draft. */
export function SmartReplies({ thread }: { thread: Thread }) {
  const openComposer = useUiStore((s) => s.openComposer);
  const enabled = useSettingsStore((s) => s.settings.ai.smartReplies);
  const tone = useSettingsStore((s) => s.settings.ai.replyTone);
  const aiLive = useAiLive();
  const [drafting, setDrafting] = useState(false);
  const given = thread.insights?.smartReplies;
  // Sample threads come with replies; real ones ask when a thread needs a reply from you.
  const wanted = enabled && aiLive && !given && thread.status === "needs_reply" && thread.type !== "spam";
  const fetched = useThreadAnswer(thread, wanted, () => aiService.getSmartReplies(thread.id, tone));
  const replies = given ?? fetched.data;
  if (!enabled || thread.type === "spam" || (!replies && !wanted)) return null;

  async function draftFull() {
    setDrafting(true);
    try {
      const body = await aiService.draftReply(thread.id, tone);
      openComposer(replyDraft(thread, body, true));
    } catch (e) {
      toast.error("Couldn't draft a reply", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setDrafting(false);
    }
  }

  return (
    <section aria-label="Suggested replies" className="space-y-2">
      <AiBadge label="Suggested replies" />
      <div className="flex flex-wrap gap-2">
        {fetched.loading && !replies && (
          <div className="flex gap-2" role="status" aria-label="Suggesting replies">
            <Skeleton className="h-8 w-32 rounded-full bg-ai-border/60" />
            <Skeleton className="h-8 w-40 rounded-full bg-ai-border/60" />
            <Skeleton className="h-8 w-28 rounded-full bg-ai-border/60" />
          </div>
        )}
        {replies?.map((reply) => (
          <button
            key={reply}
            type="button"
            onClick={() => openComposer(replyDraft(thread, reply, true))}
            className="rounded-full border border-ai-border bg-ai-surface px-3 py-1.5 text-left text-sm transition-colors hover:border-ai"
          >
            {reply}
          </button>
        ))}
        <Button variant="outline" size="sm" className="rounded-full" onClick={draftFull} disabled={drafting}>
          <Sparkles className="text-ai" />
          {drafting ? "Drafting…" : "Draft full reply"}
        </Button>
      </div>
      {fetched.error && !replies && <p className="text-sm text-muted-foreground">No suggestions: {fetched.error}</p>}
    </section>
  );
}
