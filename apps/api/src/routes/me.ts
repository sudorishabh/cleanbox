import { schema } from "@clearbox/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../plugins/errors";
import { clearSessionCookie, requireSession } from "../plugins/session";
import { destroySession } from "../auth/sessions";

/** An IANA zone name the runtime knows, as the browser reports it. */
const TimeZone = z
  .string()
  .min(1)
  .max(64)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, "unknown time zone");
const MePatch = z.object({ timezone: TimeZone }).strict();

export async function meRoutes(app: FastifyInstance, opts: { aiEnabled: boolean }) {
  const { db, config } = app.deps;

  app.get("/me", { preHandler: requireSession }, async (request) => {
    const session = request.session!;
    const [user] = await db
      .select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        timezone: schema.users.timezone,
      })
      .from(schema.users)
      .where(eq(schema.users.id, session.userId));
    if (!user) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
    const identities = await db
      .select({ method: schema.authIdentities.method, email: schema.authIdentities.email })
      .from(schema.authIdentities)
      .where(eq(schema.authIdentities.userId, session.userId))
      .orderBy(schema.authIdentities.createdAt);
    // `features` tells the web app which parts the server can run.
    return { user, identities, csrfToken: session.csrfToken, features: { ai: opts.aiEnabled } };
  });

  /** The browser's time zone, for the briefing, relative dates and (later) reminders. */
  app.patch("/me", { preHandler: requireSession }, async (request, reply) => {
    const { timezone } = MePatch.parse(request.body);
    await db.update(schema.users).set({ timezone }).where(eq(schema.users.id, request.session!.userId));
    return reply.status(204).send();
  });

  app.post("/auth/logout", { preHandler: requireSession }, async (request, reply) => {
    await destroySession(db, request.session!.idHash);
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });
}
