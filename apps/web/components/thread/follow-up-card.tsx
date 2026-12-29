"use client";

import { BellRing, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AiSurface } from "@/components/common/ai";
import { RelativeTime, TimeSince } from "@/components/common/time";
import { useNudge } from "@/hooks/use-nudge";
import type { FollowUp, Thread } from "@/lib/types";

/**
 * Shows a reminder that's set or overdue, with a nudge to send: drafted ahead of time,
 * drafted by the AI on request, or written by the user when AI is off.
 */
export function FollowUpCard({ thread, followUp }: { thread: Thread; followUp: FollowUp }) {
  const { nudge, drafting, aiLive } = useNudge();
  if (followUp.state === "resolved") return null;
  const due = followUp.state === "due";
  const name = followUp.waitingOn.name.split(" ")[0];
  const title = due ? (
    <>{name} hasn&apos;t replied in <TimeSince iso={followUp.createdAt} /></>
  ) : (
    <>Follow-up with {name} due <RelativeTime iso={followUp.dueAt} /></>
  );
  const busy = drafting === followUp.id;
  const button = (
    <Button size="sm" onClick={() => nudge(thread, followUp)} disabled={busy}>
      <Send /> {followUp.suggestedNudge ? "Review nudge" : busy ? "Drafting…" : aiLive ? "Draft nudge" : "Write nudge"}
    </Button>
  );

  if (followUp.suggestedNudge) {
    return (
      <AiSurface title={title}>
        <p className="line-clamp-3 font-serif text-[15px] leading-relaxed whitespace-pre-line text-foreground/90">
          {followUp.suggestedNudge.replace(/\n{2,}/g, "\n")}
        </p>
        <div className="mt-3 flex gap-2">{button}</div>
      </AiSurface>
    );
  }
  return (
    <section aria-label="Follow-up reminder" className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
      <BellRing aria-hidden className="size-4 text-muted-foreground" />
      <p className="mr-auto text-sm">{title}</p>
      {button}
    </section>
  );
}
