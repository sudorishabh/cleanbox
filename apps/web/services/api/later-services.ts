import { ServiceError } from "../mock/simulate";
import type { AiService, CalendarService, FollowUpService, StatsService } from "../types";

/**
 * Features that still run on sample data in the demo. With real mail they stay empty
 * until their milestone, rather than showing made-up content about threads that don't exist.
 */
const later = (what: string) => () => Promise.reject(new ServiceError(`${what} arrives in a later update.`));

export const laterAiService: AiService = {
  getBriefing: later("The daily briefing"),
  draftReply: later("AI replies"),
  rewrite: later("AI rewriting"),
};

export const laterCalendarService: CalendarService = {
  getMeetings: async () => [],
  addToCalendar: later("Adding to your calendar"),
  rsvp: later("RSVP from Clearbox"),
};

export const laterFollowUpService: FollowUpService = {
  list: async () => [],
  create: later("Follow-up reminders"),
};

export const laterStatsService: StatsService = {
  getWeekly: async () => [],
};
