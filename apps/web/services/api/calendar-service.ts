import type { CalendarService } from "../types";
import { apiFetch } from "./client";

/**
 * Meetings from invitations and from mail (Milestone 7). Answering an invitation and
 * adding to the calendar happen at the provider, so errors carry what went wrong there.
 */
export const apiCalendarService: CalendarService = {
  getMeetings(range) {
    const query = range ? `?${new URLSearchParams({ from: range.from, to: range.to })}` : "";
    return apiFetch(`/meetings${query}`);
  },
  addToCalendar(id) {
    return apiFetch(`/meetings/${id}/calendar`, { method: "POST" });
  },
  rsvp(id, value) {
    return apiFetch(`/meetings/${id}/rsvp`, { method: "POST", body: JSON.stringify({ value }) });
  },
};
