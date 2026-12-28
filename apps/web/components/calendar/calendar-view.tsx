"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { addDays, format, isSameYear, startOfDay } from "date-fns";
import { CalendarDays, ChevronLeft, ChevronRight, List, Mail } from "lucide-react";
import { AiBadge } from "@/components/common/ai";
import { ErrorBanner } from "@/components/common/states";
import { MeetingCard } from "@/components/thread/meeting-card";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAsync } from "@/hooks/use-async";
import { useNow } from "@/hooks/use-now";
import { KIND_META, isCanceled } from "@/lib/calendar";
import type { CalendarItemKind, Meeting } from "@/lib/types";
import { cn } from "@/lib/utils";
import { calendarService } from "@/services";
import { AgendaView } from "./agenda-view";
import { WeekView } from "./week-view";

type View = "week" | "agenda";
const SPAN: Record<View, number> = { week: 7, agenda: 14 };
const KINDS = Object.keys(KIND_META) as CalendarItemKind[];

function rangeLabel(first: Date, last: Date) {
  const sameYear = isSameYear(first, last);
  return `${format(first, sameYear ? "MMM d" : "MMM d, yyyy")} – ${format(last, "MMM d, yyyy")}`;
}

/**
 * Meetings, events and deadlines the AI found in email. The week starts
 * today so what's next is always on screen; every item links to its email.
 */
export function CalendarView() {
  const now = useNow();
  const data = useAsync(() => calendarService.getMeetings(), []);
  const [view, setView] = useState<View>("week");
  const [startOffset, setStartOffset] = useState(0);
  const [kinds, setKinds] = useState<CalendarItemKind[]>(KINDS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // RSVPs and calendar adds made from the detail panel, layered over the loaded list.
  const [edits, setEdits] = useState<Record<string, Meeting>>({});

  const meetings = useMemo(
    () => (data.data ?? []).map((m) => edits[m.id] ?? m).filter((m) => kinds.includes(m.kind)),
    [data.data, edits, kinds],
  );
  const selected = selectedId ? meetings.find((m) => m.id === selectedId) ?? null : null;

  const span = SPAN[view];
  // `now` ticks every minute; the days only change when the date does.
  const today = now?.toDateString();
  const days = useMemo(
    () => (today ? Array.from({ length: span }, (_, i) => addDays(startOfDay(new Date(today)), startOffset + i)) : []),
    [today, startOffset, span],
  );
  const inRange = days.length
    ? meetings.filter((m) => new Date(m.start) >= days[0] && new Date(m.start) < addDays(days[days.length - 1], 1))
    : [];
  const needsReply = inRange.filter((m) => m.kind === "meeting" && m.rsvp === "needs_action" && !isCanceled(m)).length;
  const loading = data.status === "loading" || !now;
  const spanWord = view === "week" ? "week" : "two weeks";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 py-4 md:px-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="sm" onClick={() => setStartOffset(0)} disabled={startOffset === 0}>
            Today
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Previous ${spanWord}`} onClick={() => setStartOffset((o) => o - span)}>
            <ChevronLeft />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Next ${spanWord}`} onClick={() => setStartOffset((o) => o + span)}>
            <ChevronRight />
          </Button>
        </div>
        <div className="min-w-0">
          <h2 className="text-base font-semibold" aria-live="polite">
            {days.length ? rangeLabel(days[0], days[days.length - 1]) : " "}
          </h2>
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <AiBadge label="Found in your email" />
            {!loading && needsReply > 0 && (
              <span>
                {needsReply} {needsReply === 1 ? "invitation needs" : "invitations need"} a reply
              </span>
            )}
          </p>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="multiple"
            variant="outline"
            size="sm"
            value={kinds}
            onValueChange={(v) => v.length && setKinds(v as CalendarItemKind[])}
            aria-label="Show"
          >
            {KINDS.map((k) => {
              const { label, colors, icon: Icon } = KIND_META[k];
              return (
                <ToggleGroupItem key={k} value={k} className="gap-1.5">
                  <Icon aria-hidden className={cn(colors.text)} />
                  {label}
                </ToggleGroupItem>
              );
            })}
          </ToggleGroup>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={view}
            onValueChange={(v) => {
              if (!v) return;
              setView(v as View);
              setStartOffset(0);
            }}
            aria-label="Calendar view"
            className="hidden md:flex"
          >
            <ToggleGroupItem value="week" className="gap-1.5">
              <CalendarDays aria-hidden /> Week
            </ToggleGroupItem>
            <ToggleGroupItem value="agenda" className="gap-1.5">
              <List aria-hidden /> Agenda
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {data.status === "error" && (
        <ErrorBanner title="Your calendar didn't load" message={data.error} actionLabel="Try again" onAction={data.reload} />
      )}

      {loading ? (
        <div className="grid flex-1 gap-2" role="status" aria-label="Loading calendar">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="min-h-80 w-full flex-1" />
        </div>
      ) : data.status === "ready" && now ? (
        <>
          {view === "week" && (
            <div className="hidden min-h-0 flex-1 md:flex">
              <WeekView days={days} meetings={inRange} now={now} onSelect={(m) => setSelectedId(m.id)} />
            </div>
          )}
          {/* Phones always get the agenda; seven columns don't fit. */}
          <AgendaView
            days={days}
            meetings={inRange}
            now={now}
            onSelect={(m) => setSelectedId(m.id)}
            className={cn("min-h-0 overflow-y-auto pb-4", view === "week" && "md:hidden")}
          />
        </>
      ) : null}

      <Sheet open={!!selected} onOpenChange={(open) => !open && setSelectedId(null)}>
        <SheetContent className="w-full gap-0 sm:max-w-md">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle>{KIND_META[selected.kind].label.slice(0, -1)} details</SheetTitle>
                <SheetDescription>Found in an email from {selected.organizer.name}</SheetDescription>
              </SheetHeader>
              <div className="space-y-4 overflow-y-auto px-4 pb-4">
                <MeetingCard
                  key={selected.id}
                  meeting={selected}
                  onChange={(m) => setEdits((e) => ({ ...e, [m.id]: m }))}
                />
                <Button asChild variant="outline" className="w-full">
                  <Link href={`/inbox/${selected.threadId}`}>
                    <Mail /> Open source email
                  </Link>
                </Button>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
