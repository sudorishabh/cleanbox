import { schema } from "@clearbox/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { HttpError } from "../plugins/errors";
import { clearSessionCookie, requireSession } from "../plugins/session";
import { destroySession } from "../auth/sessions";

export async function meRoutes(app: FastifyInstance) {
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
    return { user, identities, csrfToken: session.csrfToken };
  });

  app.post("/auth/logout", { preHandler: requireSession }, async (request, reply) => {
    await destroySession(db, request.session!.idHash);
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });
}
