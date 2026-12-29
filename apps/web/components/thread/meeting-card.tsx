"use client";

import { useState } from "react";
import { format } from "date-fns";
import { CalendarCheck, CalendarDays, CalendarPlus, Clock, MapPin, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AiBadge } from "@/components/common/ai";
import { PersonAvatar } from "@/components/common/person-avatar";
import { RSVP_LABEL } from "@/lib/calendar";
import type { Meeting, Rsvp } from "@/lib/types";
import { cn } from "@/lib/utils";
import { calendarService } from "@/services";

function when(m: Meeting) {
  const start = new Date(m.start);
  if (m.allDay) return format(start, "EEEE, MMM d");
  return `${format(start, "EEEE, MMM d · h:mm")} – ${format(new Date(m.end), "h:mm a")}`;
}

const failure = (e: unknown) => (e instanceof Error ? e.message : "Try again.");

const KIND_LABEL = { meeting: "Meeting", deadline: "Deadline", event: "Event" } as const;

/** A meeting from a calendar invitation, or a meeting, event or deadline the AI found in the email. */
export function MeetingCard({
  meeting: initial,
  onChange,
}: {
  meeting: Meeting;
  /** Called with the saved meeting after an RSVP or calendar add. */
  onChange?: (meeting: Meeting) => void;
}) {
  const [meeting, setLocal] = useState(initial);
  const [busy, setBusy] = useState(false);
  const setMeeting = (next: Meeting) => {
    setLocal(next);
    onChange?.(next);
  };
  const canceled = meeting.change === "cancellation";
  // Sample meetings leave `invitation` out; only an invitation can be answered.
  const answerable = meeting.kind === "meeting" && meeting.invitation !== false;

  async function addToCalendar() {
    setBusy(true);
    try {
      setMeeting(await calendarService.addToCalendar(meeting.id));
      toast.success("Added to calendar", { description: meeting.title });
    } catch (e) {
      toast.error("Not added to your calendar", { description: failure(e) });
    } finally {
      setBusy(false);
    }
  }

  async function rsvp(value: Exclude<Rsvp, "needs_action">) {
    const before = meeting;
    setMeeting({ ...meeting, rsvp: value });
    try {
      setMeeting(await calendarService.rsvp(meeting.id, value));
      toast.success(`RSVP sent: ${RSVP_LABEL[value]}`);
    } catch (e) {
      setMeeting(before);
      toast.error("Your answer wasn't sent", { description: failure(e) });
    }
  }

  return (
    <section aria-label={meeting.invitation ? "Invitation" : "Detected meeting"} className="rounded-lg border bg-card">
      <header className="flex items-center gap-2 border-b px-3.5 py-2">
        {meeting.invitation ? (
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <CalendarDays aria-hidden className="size-3.5" /> Invitation
          </span>
        ) : (
          <AiBadge label={`${KIND_LABEL[meeting.kind]} detected`} />
        )}
        {meeting.change === "reschedule" && meeting.previousStart && (
          <span className="ml-auto text-xs text-amber-700 dark:text-amber-300">
            Moved from {format(new Date(meeting.previousStart), "EEE h:mm a")}
          </span>
        )}
        {canceled && <span className="ml-auto text-xs font-medium text-destructive">Canceled</span>}
      </header>
      <div className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-start">
        <div className="flex size-12 shrink-0 flex-col items-center justify-center rounded-md border bg-background">
          <span className="text-[10px] font-medium text-rose-600 uppercase">{format(new Date(meeting.start), "MMM")}</span>
          <span className="text-lg leading-none font-semibold">{format(new Date(meeting.start), "d")}</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className={cn("font-medium", canceled && "text-muted-foreground line-through")}>{meeting.title}</p>
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <Clock aria-hidden className="size-3.5" /> {when(meeting)}
          </p>
          {meeting.location && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <MapPin aria-hidden className="size-3.5" /> {meeting.location}
            </p>
          )}
          {meeting.joinUrl && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Video aria-hidden className="size-3.5" /> Online meeting link
            </p>
          )}
          {meeting.attendees.length > 1 && (
            <div className="flex items-center gap-2 pt-1">
              <div className="flex -space-x-1">
                {meeting.attendees.slice(0, 5).map((p) => (
                  <PersonAvatar key={p.email} person={p} className="size-7 text-[10px] ring-2 ring-card" />
                ))}
              </div>
              <span className="text-xs text-muted-foreground">
                {meeting.attendees.map((p) => p.name.split(" ")[0]).join(", ")}
              </span>
            </div>
          )}
        </div>
      </div>
      {!canceled && (
        <footer className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2.5">
          {answerable && (
            <div role="group" aria-label="RSVP" className="flex gap-1">
              {(["accepted", "tentative", "declined"] as const).map((v) => (
                <Button
                  key={v}
                  size="sm"
                  variant={meeting.rsvp === v ? "secondary" : "ghost"}
                  aria-pressed={meeting.rsvp === v}
                  onClick={() => rsvp(v)}
                >
                  {v === "accepted" ? "Accept" : v === "tentative" ? "Maybe" : "Decline"}
                </Button>
              ))}
            </div>
          )}
          <div className="ml-auto">
            {meeting.addedToCalendar ? (
              <span className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
                <CalendarCheck aria-hidden className="size-4" /> On your calendar
              </span>
            ) : (
              <Button size="sm" variant="outline" onClick={addToCalendar} disabled={busy}>
                <CalendarPlus />
                {busy ? "Adding…" : "Add to calendar"}
              </Button>
            )}
          </div>
        </footer>
      )}
    </section>
  );
}
