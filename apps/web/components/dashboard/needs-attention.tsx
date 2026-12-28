"use client";

import Link from "next/link";
import { CircleCheck, Sparkles } from "lucide-react";
import { AccountDot } from "@/components/common/account-dot";
import { PriorityIndicator } from "@/components/common/priority-indicator";
import { EmptyState, ListSkeleton } from "@/components/common/states";
import { ListTime } from "@/components/common/time";
import { senderLine } from "@/components/inbox/thread-list-item";
import type { Thread } from "@/lib/types";
import { Section } from "./section";

/** The five most important emails that need you, ranked by priority score. */
export function NeedsAttention({ threads, loading }: { threads: Thread[]; loading: boolean }) {
  const top = threads
    .filter((t) => t.status === "needs_reply" || t.status === "follow_up_due")
    .sort((a, b) => b.priority.score - a.priority.score)
    .slice(0, 5);

  return (
    <Section title="Needs your attention" href="/inbox?status=needs_reply" linkLabel="Open Needs Reply">
      <div className="overflow-hidden rounded-xl border">
        {loading ? (
          <ListSkeleton rows={5} label="Loading priority emails" />
        ) : top.length === 0 ? (
          <EmptyState icon={CircleCheck} title="Nothing urgent" description="No one is waiting on you right now." />
        ) : (
          <ol className="divide-y">
            {top.map((t) => (
              <li key={t.id}>
                <Link
                  href={`/inbox/${t.id}?status=${t.status}`}
                  className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-accent/60"
                >
                  <PriorityIndicator priority={t.priority} className="mt-1" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <AccountDot accountId={t.accountId} />
                      <span className="truncate text-sm font-medium">{senderLine(t)}</span>
                      <ListTime iso={t.lastMessageAt} className="ml-auto shrink-0 text-xs text-muted-foreground" />
                    </div>
                    <p className="truncate text-sm">{t.subject}</p>
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-ai-foreground">
                      <Sparkles aria-hidden className="size-3 text-ai" />
                      {t.priority.reasons.slice(0, 2).join(" · ")}
                    </p>
                  </div>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Section>
  );
}
