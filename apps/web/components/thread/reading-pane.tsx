"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { BellRing, MailX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountDot } from "@/components/common/account-dot";
import { LabelChip, StatusChip } from "@/components/common/category-chip";
import { PriorityIndicator } from "@/components/common/priority-indicator";
import { EmptyState } from "@/components/common/states";
import { describeSnooze } from "@/lib/snooze";
import type { FollowUp, Meeting, Thread } from "@/lib/types";
import { calendarService, followUpService } from "@/services";
import { useAccount } from "@/stores/account-store";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useInboxNavigation } from "@/hooks/use-inbox-navigation";
import { AiSummary } from "./ai-summary";
import { CategoryCorrection } from "./category-correction";
import { FollowUpCard } from "./follow-up-card";
import { MeetingCard } from "./meeting-card";
import { MessageItem } from "./message-item";
import { SmartReplies } from "./smart-replies";
import { ThreadToolbar } from "./thread-toolbar";
import { UnsubscribeCard } from "./unsubscribe-card";

interface Extras {
  threadId: string;
  meeting: Meeting | null;
  followUp: FollowUp | null;
}

/** Meeting and follow-up linked to the thread, fetched alongside it. */
function useThreadExtras(thread: Thread | null): Extras | null {
  const [extras, setExtras] = useState<Extras | null>(null);
  const threadId = thread?.id;
  const meetingId = thread?.meetingId;
  const followUpId = thread?.followUpId;

  useEffect(() => {
    if (!threadId) return;
    let cancelled = false;
    void Promise.all([
      meetingId ? calendarService.getMeetings() : Promise.resolve([]),
      followUpId ? followUpService.list() : Promise.resolve([]),
    ]).then(([meetings, followUps]) => {
      if (cancelled) return;
      setExtras({
        threadId,
        meeting: meetings.find((m) => m.id === meetingId) ?? null,
        followUp: followUps.find((f) => f.id === followUpId) ?? null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [threadId, meetingId, followUpId]);

  return extras?.threadId === threadId ? extras : null;
}

function PaneSkeleton() {
  return (
    <div role="status" aria-label="Loading email" className="mx-auto w-full max-w-3xl space-y-4 px-6 py-6">
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-24 w-full rounded-lg" />
      <Skeleton className="h-40 w-full rounded-lg" />
    </div>
  );
}

function ThreadHeader({ thread }: { thread: Thread }) {
  const account = useAccount(thread.accountId);
  const priorityScoring = useSettingsStore((s) => s.settings.ai.priorityScoring);
  return (
    <header className="space-y-2.5">
      <h2 className="text-xl font-semibold tracking-tight text-balance">{thread.subject}</h2>
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusChip status={thread.status} size="md" />
        <CategoryCorrection thread={thread} />
        {thread.labelIds.map((id) => (
          <LabelChip key={id} labelId={id} size="md" />
        ))}
        {priorityScoring && (
          <span className="ml-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
            <PriorityIndicator priority={thread.priority} />
            {thread.priority.reasons[0]}
          </span>
        )}
        {account && (
          <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <AccountDot account={account} />
            {account.displayName}
          </span>
        )}
      </div>
      {thread.status === "reminder" && thread.snoozedUntil && (
        <p className="flex items-center gap-1.5 text-sm text-violet-700 dark:text-violet-300">
          <BellRing aria-hidden className="size-4" />
          Reminder {describeSnooze(new Date(thread.snoozedUntil))}
          {thread.reminderNote && <span className="text-muted-foreground">: {thread.reminderNote}</span>}
        </p>
      )}
    </header>
  );
}

export function ReadingPane() {
  const { threadId } = useParams<{ threadId: string }>();
  const openThread = useInboxStore((s) => s.openThread);
  const thread = useInboxStore((s) => s.activeThread);
  const activeStatus = useInboxStore((s) => s.activeStatus);
  const meetingExtraction = useSettingsStore((s) => s.settings.ai.meetingExtraction);
  const followUpDetection = useSettingsStore((s) => s.settings.ai.followUpDetection);
  const { close } = useInboxNavigation();

  useEffect(() => {
    void openThread(threadId);
  }, [threadId, openThread]);

  const current = thread?.id === threadId ? thread : null;
  const extras = useThreadExtras(current);

  if (!current) {
    if (activeStatus === "error") {
      return (
        <EmptyState
          className="flex-1"
          icon={MailX}
          title="This email isn't available"
          description="It may have been deleted, or its account was disconnected."
          action={
            <Button variant="outline" size="sm" onClick={close}>
              Back to list
            </Button>
          }
        />
      );
    }
    return <PaneSkeleton />;
  }

  const lastIndex = current.messages.length - 1;
  return (
    <>
      <ThreadToolbar thread={current} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-5 md:px-6">
          <ThreadHeader thread={current} />
          <UnsubscribeCard thread={current} />
          {followUpDetection && extras?.followUp && <FollowUpCard thread={current} followUp={extras.followUp} />}
          <AiSummary thread={current} />
          {meetingExtraction && extras?.meeting && <MeetingCard key={extras.meeting.id} meeting={extras.meeting} />}
          <div className="divide-y rounded-lg border">
            {current.messages.map((m, i) => (
              <MessageItem key={m.id} message={m} defaultOpen={i === lastIndex || current.messages.length <= 2} />
            ))}
          </div>
          <SmartReplies thread={current} />
        </div>
      </div>
    </>
  );
}
