"use client";

import { useState } from "react";
import { toast } from "sonner";
import { replyDraft } from "@/lib/compose";
import type { FollowUp, Thread } from "@/lib/types";
import { aiService } from "@/services";
import { useAiLive } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";

/**
 * Opens a follow-up email to the person who hasn't replied. A nudge drafted ahead of time
 * is used as is; otherwise the AI drafts one on request, and without AI the user writes it.
 */
export function useNudge() {
  const openComposer = useUiStore((s) => s.openComposer);
  const tone = useSettingsStore((s) => s.settings.ai.replyTone);
  const aiLive = useAiLive();
  const [drafting, setDrafting] = useState<string | null>(null);

  async function nudge(thread: Thread, followUp: FollowUp) {
    const open = (body: string, aiDrafted: boolean) =>
      openComposer({ ...replyDraft(thread, body, aiDrafted), mode: "nudge", to: followUp.waitingOn.email });
    if (followUp.suggestedNudge) return open(followUp.suggestedNudge, true);
    if (!aiLive) return open("", false);
    setDrafting(followUp.id);
    try {
      open(await aiService.draftNudge(followUp.id, tone), true);
    } catch (e) {
      toast.error("Couldn't draft a nudge", { description: e instanceof Error ? e.message : undefined });
      open("", false);
    } finally {
      setDrafting(null);
    }
  }

  return { nudge, drafting, aiLive };
}
