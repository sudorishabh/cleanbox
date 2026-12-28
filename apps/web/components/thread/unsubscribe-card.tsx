"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AiSurface } from "@/components/common/ai";
import type { Thread } from "@/lib/types";
import { emailService } from "@/services";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";

export function UnsubscribeCard({ thread }: { thread: Thread }) {
  const enabled = useSettingsStore((s) => s.settings.ai.unsubscribeSuggestions);
  const refreshCounts = useInboxStore((s) => s.refreshCounts);
  const loadThreads = useInboxStore((s) => s.loadThreads);
  const [state, setState] = useState<"idle" | "busy" | "dismissed" | "done">("idle");
  if (!enabled || !thread.insights?.unsubscribeSuggested || state === "dismissed") return null;
  const sender = thread.messages[0].from.name;

  if (state === "done") {
    return (
      <p className="rounded-lg border px-3.5 py-2.5 text-sm text-muted-foreground" role="status">
        Unsubscribed from {sender}. Existing emails were moved to Done.
      </p>
    );
  }

  return (
    <AiSurface title="Unsubscribe suggestion">
      <p className="text-sm">
        You haven&apos;t opened an email from <span className="font-medium">{sender}</span> in over 6 weeks.
      </p>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          disabled={state === "busy"}
          onClick={async () => {
            setState("busy");
            await emailService.unsubscribe(thread.id);
            setState("done");
            toast.success(`Unsubscribed from ${sender}`);
            void refreshCounts();
            void loadThreads(useInboxStore.getState().filter, { silent: true });
          }}
        >
          {state === "busy" ? "Unsubscribing…" : "Unsubscribe"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setState("dismissed")}>
          Keep it
        </Button>
      </div>
    </AiSurface>
  );
}
