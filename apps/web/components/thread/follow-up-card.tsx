"use client";

import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AiSurface } from "@/components/common/ai";
import { RelativeTime, TimeSince } from "@/components/common/time";
import type { FollowUp, Thread } from "@/lib/types";
import { useUiStore } from "@/stores/ui-store";

/** Shows when a reply is overdue, with an AI-drafted nudge ready to send. */
export function FollowUpCard({ thread, followUp }: { thread: Thread; followUp: FollowUp }) {
  const openComposer = useUiStore((s) => s.openComposer);
  if (followUp.state === "resolved" || !followUp.suggestedNudge) return null;
  const due = followUp.state === "due";
  const name = followUp.waitingOn.name.split(" ")[0];

  return (
    <AiSurface
      title={
        due ? (
          <>{name} hasn&apos;t replied in <TimeSince iso={followUp.createdAt} /></>
        ) : (
          <>Follow-up with {name} due <RelativeTime iso={followUp.dueAt} /></>
        )
      }
    >
      <p className="line-clamp-3 font-serif text-[15px] leading-relaxed whitespace-pre-line text-foreground/90">
        {followUp.suggestedNudge.replace(/\n{2,}/g, "\n")}
      </p>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          onClick={() =>
            openComposer({
              mode: "nudge",
              threadId: thread.id,
              accountId: thread.accountId,
              to: followUp.waitingOn.email,
              subject: thread.subject.startsWith("Re:") ? thread.subject : `Re: ${thread.subject}`,
              body: followUp.suggestedNudge ?? "",
              aiDrafted: true,
            })
          }
        >
          <Send /> Review nudge
        </Button>
      </div>
    </AiSurface>
  );
}
