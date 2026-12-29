"use client";

import { format } from "date-fns";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AiBadge } from "@/components/common/ai";
import { ErrorBanner } from "@/components/common/states";
import { useAsync } from "@/hooks/use-async";
import { aiService } from "@/services";
import { useAiLive } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";

/** The day's summary, written like a short note rather than a widget. */
export function DailyBriefing() {
  return useAiLive() ? <Briefing /> : <BriefingLater />;
}

/** Without AI on the server there's no briefing, so the space says so plainly. */
function BriefingLater() {
  return (
    <section aria-label="Daily briefing" className="rounded-xl border border-dashed px-5 py-5 md:px-7 md:py-6">
      <h2 className="font-serif text-[28px] leading-tight tracking-tight md:text-[32px]">{format(new Date(), "EEEE, MMMM d")}.</h2>
      <p className="mt-3 max-w-[62ch] text-sm text-muted-foreground">
        Your mail is sorted by what needs you, using your mail provider&apos;s own signals. A written briefing of your day appears
        here once AI sorting is turned on.
      </p>
    </section>
  );
}

function Briefing() {
  const enabled = useSettingsStore((s) => s.settings.ai.dailyBriefing);
  const briefing = useAsync(() => aiService.getBriefing());
  if (!enabled) return null;

  return (
    <section
      aria-label="Daily briefing"
      aria-busy={briefing.status === "loading"}
      className="rounded-xl border border-ai-border bg-ai-surface px-5 py-5 md:px-7 md:py-6"
    >
      <div className="flex items-center gap-2">
        <AiBadge label="Daily briefing" />
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto text-muted-foreground"
          aria-label="Refresh briefing"
          onClick={briefing.reload}
          disabled={briefing.status === "loading"}
        >
          <RefreshCw className={briefing.status === "loading" ? "animate-spin" : undefined} />
        </Button>
      </div>

      {briefing.status === "loading" && (
        <div className="mt-3 space-y-3" role="status" aria-label="Reading your inbox">
          <Skeleton className="h-8 w-64 bg-ai-border/60" />
          <Skeleton className="h-4 w-full max-w-xl bg-ai-border/60" />
          <Skeleton className="h-4 w-5/6 max-w-lg bg-ai-border/60" />
        </div>
      )}
      {briefing.status === "error" && (
        <ErrorBanner className="mt-3" title="Couldn't write today's briefing" message={briefing.error} actionLabel="Try again" onAction={briefing.reload} />
      )}
      {briefing.status === "ready" && (
        <div className="mt-2">
          <p className="text-xs text-muted-foreground">{format(new Date(briefing.data.generatedAt), "EEEE, MMMM d")}</p>
          <h2 className="mt-1 font-serif text-[28px] leading-tight tracking-tight md:text-[32px]">{briefing.data.greeting}.</h2>
          <div className="mt-3 max-w-[62ch] space-y-2.5 font-serif text-[17px] leading-relaxed text-foreground/90">
            {briefing.data.paragraphs.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
