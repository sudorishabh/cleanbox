"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AiBadge } from "@/components/common/ai";
import { replyDraft } from "@/lib/compose";
import type { Thread } from "@/lib/types";
import { aiService } from "@/services";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";

/** Three one-tap replies plus a full AI draft. */
export function SmartReplies({ thread }: { thread: Thread }) {
  const openComposer = useUiStore((s) => s.openComposer);
  const enabled = useSettingsStore((s) => s.settings.ai.smartReplies);
  const tone = useSettingsStore((s) => s.settings.ai.replyTone);
  const [drafting, setDrafting] = useState(false);
  const replies = thread.insights?.smartReplies;
  if (!enabled || !replies || thread.type === "spam") return null;

  async function draftFull() {
    setDrafting(true);
    const body = await aiService.draftReply(thread.id, tone);
    setDrafting(false);
    openComposer(replyDraft(thread, body, true));
  }

  return (
    <section aria-label="Suggested replies" className="space-y-2">
      <AiBadge label="Suggested replies" />
      <div className="flex flex-wrap gap-2">
        {replies.map((reply) => (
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
    </section>
  );
}
