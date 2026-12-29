import { addMeetingToCalendar, listMeetings, MeetingError, rsvpMeeting } from "@clearbox/mail";
import { ProviderError } from "@clearbox/providers";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { MailProviders } from "../mail/providers";
import { HttpError } from "../plugins/errors";
import { requireSession } from "../plugins/session";

const IdParams = z.object({ id: z.uuid() });
const RangeQuery = z.object({ from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional() });
const RsvpBody = z.object({ value: z.enum(["accepted", "tentative", "declined"]) }).strict();

/** Errors whose message is safe to show; none repeats anything from the meeting. */
function calendarFailure(request: FastifyRequest, error: unknown): never {
  if (error instanceof MeetingError) {
    const status = { not_found: 404, no_invitation: 409, canceled: 409, reconnect_required: 409 }[error.code];
    throw new HttpError(status, error.code, error.message);
  }
  if (error instanceof ProviderError) {
    request.log.warn({ code: error.code }, "calendar action failed");
    if (error.code === "forbidden") {
      throw new HttpError(403, "calendar_access", "Clearbox can't reach this calendar. Reconnect the mailbox and allow calendar access.");
    }
    if (error.code === "not-found") {
      throw new HttpError(404, "not_on_calendar", "This invitation isn't on your calendar, so it can't be answered here.");
    }
    if (error.code === "rate-limited") throw new HttpError(429, "provider_busy", "Your calendar is busy. Try again in a minute.");
    throw new HttpError(502, "provider_unavailable", "Couldn't reach your calendar. Try again.");
  }
  throw error;
}

/**
 * Meetings come from invitations and from what the model reads in mail. Answering and
 * adding to the calendar happen at the provider while the user waits, so failures show.
 */
export async function meetingRoutes(app: FastifyInstance, opts: { providers: MailProviders }) {
  const { config, db, redis } = app.deps;
  const deps = { db, redis, providers: opts.providers, tokenKeys: config.tokenKeys, contentKeys: config.contentKeys };
  const limits = { rateLimit: { max: 30, timeWindow: "1 minute" } };

  app.get("/meetings", { preHandler: requireSession }, async (request) => {
    const { from, to } = RangeQuery.parse(request.query);
    return listMeetings(deps, request.session!.userId, {
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
    });
  });

  app.post("/meetings/:id/rsvp", { config: limits, preHandler: requireSession }, async (request) => {
    const { id } = IdParams.parse(request.params);
    const { value } = RsvpBody.parse(request.body);
    try {
      return await rsvpMeeting(deps, request.session!.userId, id, value);
    } catch (error) {
      calendarFailure(request, error);
    }
  });

  app.post("/meetings/:id/calendar", { config: limits, preHandler: requireSession }, async (request) => {
    const { id } = IdParams.parse(request.params);
    try {
      return await addMeetingToCalendar(deps, request.session!.userId, id);
    } catch (error) {
      calendarFailure(request, error);
    }
  });
}
