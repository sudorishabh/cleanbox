import { cancelFollowUp, listFollowUps, publishEvent, recheckThreads, setFollowUp, toFollowUp } from "@clearbox/mail";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "../plugins/errors";
import { requireSession } from "../plugins/session";

const IdParams = z.object({ id: z.uuid() });
const CreateBody = z.object({ threadId: z.uuid(), days: z.number().int().min(1).max(60) }).strict();

/**
 * "Remind me if no reply in N days." A follow-up is a timer in the database: the worker's
 * sweep makes it due and notifies the user, and a reply resolves it.
 */
export async function followUpRoutes(app: FastifyInstance) {
  const { db, redis } = app.deps;

  /** Tells the web app the thread's status may have changed. */
  async function changed(userId: string, threadId: string) {
    await recheckThreads(db, [threadId], new Date());
    await publishEvent(redis, userId, { type: "threads.changed", threadIds: [threadId], removedIds: [] });
  }

  app.get("/follow-ups", { preHandler: requireSession }, async (request) => listFollowUps(db, request.session!.userId, new Date()));

  app.post("/follow-ups", { preHandler: requireSession }, async (request, reply) => {
    const { threadId, days } = CreateBody.parse(request.body);
    const userId = request.session!.userId;
    const set = await setFollowUp(db, userId, threadId, days, new Date());
    if (!set) throw new HttpError(404, "not_found", "That conversation isn't here any more.");
    await changed(userId, threadId);
    return reply.status(201).send(toFollowUp(set.row, set.mailboxId));
  });

  app.delete("/follow-ups/:id", { preHandler: requireSession }, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const userId = request.session!.userId;
    const threadId = await cancelFollowUp(db, userId, id);
    if (!threadId) throw new HttpError(404, "not_found", "That reminder isn't here any more.");
    await changed(userId, threadId);
    return reply.status(204).send();
  });
}
