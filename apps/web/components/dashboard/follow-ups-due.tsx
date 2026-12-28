"use client";

import Link from "next/link";
import { CircleCheck, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PersonAvatar } from "@/components/common/person-avatar";
import { EmptyState, ListSkeleton } from "@/components/common/states";
import { TimeSince } from "@/components/common/time";
import { replyDraft } from "@/lib/compose";
import type { FollowUp, Thread } from "@/lib/types";
import { useUiStore } from "@/stores/ui-store";
import { Section } from "./section";

/** Overdue replies, each with an AI-drafted nudge one click away. */
export function FollowUpsDue({
  followUps,
  threads,
  loading,
}: {
  followUps: FollowUp[];
  threads: Thread[];
  loading: boolean;
}) {
  const openComposer = useUiStore((s) => s.openComposer);
  const due = followUps
    .filter((f) => f.state === "due")
    .map((f) => ({ followUp: f, thread: threads.find((t) => t.id === f.threadId) }))
    .filter((x): x is { followUp: FollowUp; thread: Thread } => !!x.thread);

  return (
    <Section title="Follow-ups due" href="/follow-ups" linkLabel="Open board">
      <div className="overflow-hidden rounded-xl border">
        {loading ? (
          <ListSkeleton rows={3} label="Loading follow-ups" />
        ) : due.length === 0 ? (
          <EmptyState icon={CircleCheck} title="No follow-ups due" description="Everyone you're waiting on still has time." />
        ) : (
          <ul className="divide-y">
            {due.map(({ followUp, thread }) => (
              <li key={followUp.id} className="flex items-center gap-3 px-4 py-3">
                <PersonAvatar person={followUp.waitingOn} />
                <div className="min-w-0 flex-1">
                  <Link href={`/inbox/${thread.id}?status=follow_up_due`} className="block truncate text-sm font-medium hover:underline">
                    {thread.subject}
                  </Link>
                  <p className="truncate text-xs text-muted-foreground">
                    {followUp.waitingOn.name} hasn&apos;t replied in <TimeSince iso={followUp.createdAt} />
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    openComposer({
                      ...replyDraft(thread, followUp.suggestedNudge ?? "", true),
                      mode: "nudge",
                      to: followUp.waitingOn.email,
                    })
                  }
                >
                  <Send /> Nudge
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
