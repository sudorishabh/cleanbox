"use client";

import { ErrorBanner } from "@/components/common/states";
import { useAsync } from "@/hooks/use-async";
import { calendarService, emailService, followUpService } from "@/services";
import { DailyBriefing } from "./daily-briefing";
import { FollowUpsDue } from "./follow-ups-due";
import { NeedsAttention } from "./needs-attention";
import { StatusStrip } from "./status-strip";
import { TodayTimeline } from "./today-timeline";
import { WeeklyActivity } from "./weekly-activity";

export function DashboardView() {
  const data = useAsync(async () => {
    const [page, followUps, meetings] = await Promise.all([
      emailService.getThreads({ statuses: ["needs_reply", "follow_up_due", "waiting"] }),
      followUpService.list(),
      calendarService.getMeetings(),
    ]);
    return { threads: page.threads, followUps, meetings };
  });
  const loading = data.status === "loading";
  const threads = data.data?.threads ?? [];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-7 px-4 py-6 md:px-8">
        {data.status === "error" && (
          <ErrorBanner title="Some of your dashboard didn't load" message={data.error} actionLabel="Try again" onAction={data.reload} />
        )}
        <div className="grid gap-6 lg:grid-cols-5">
          <div className="min-w-0 lg:col-span-3">
            <DailyBriefing />
          </div>
          <div className="min-w-0 lg:col-span-2">
            <TodayTimeline meetings={data.data?.meetings ?? []} loading={loading} />
          </div>
        </div>
        <StatusStrip />
        <div className="grid gap-6 lg:grid-cols-5">
          <div className="min-w-0 lg:col-span-3">
            <NeedsAttention threads={threads} loading={loading} />
          </div>
          <div className="min-w-0 lg:col-span-2">
            <FollowUpsDue followUps={data.data?.followUps ?? []} threads={threads} loading={loading} />
          </div>
        </div>
        <WeeklyActivity />
      </div>
    </div>
  );
}
