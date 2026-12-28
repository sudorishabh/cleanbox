import type { CalendarService } from "../types";
import { connectedAccounts, getDb } from "./db";
import { simulate } from "./simulate";

function findMeeting(id: string) {
  const meeting = getDb().meetings.find((m) => m.id === id);
  if (!meeting) throw new Error(`Meeting ${id} not found`);
  return meeting;
}

export const mockCalendarService: CalendarService = {
  getMeetings(range) {
    return simulate(
      () => {
        const connected = new Set(connectedAccounts().map((a) => a.id));
        return getDb()
          .meetings.filter((m) => connected.has(m.accountId))
          .filter((m) => !range || (m.end >= range.from && m.start <= range.to))
          .sort((a, b) => a.start.localeCompare(b.start));
      },
      { canFail: true },
    );
  },

  addToCalendar(id) {
    return simulate(() => Object.assign(findMeeting(id), { addedToCalendar: true }), { latency: 500 });
  },

  rsvp(id, value) {
    return simulate(
      () => {
        const meeting = findMeeting(id);
        meeting.rsvp = value;
        if (value === "accepted") meeting.addedToCalendar = true;
        return meeting;
      },
      { latency: 400 },
    );
  },
};
