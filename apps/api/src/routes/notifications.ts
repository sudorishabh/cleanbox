import { schema } from "@clearbox/db";
import { and, count, desc, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireSession } from "../plugins/session";

const ListQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });
const ReadBody = z.object({ ids: z.array(z.uuid()).min(1).max(100) }).strict();

/** Notifications hold a kind and a thread link only; the web app words them. */
export async function notificationRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get("/notifications", { preHandler: requireSession }, async (request) => {
    const { limit } = ListQuery.parse(request.query);
    const userId = request.session!.userId;
    const rows = await db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.userId, userId))
      .orderBy(desc(schema.notifications.createdAt))
      .limit(limit);
    const [unread] = await db
      .select({ n: count() })
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, userId), isNull(schema.notifications.readAt)));
    return {
      notifications: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        threadId: r.threadId,
        createdAt: r.createdAt.toISOString(),
        readAt: r.readAt?.toISOString() ?? null,
      })),
      unreadCount: unread?.n ?? 0,
    };
  });

  app.post("/notifications/read", { preHandler: requireSession }, async (request) => {
    const { ids } = ReadBody.parse(request.body);
    const read = await db
      .update(schema.notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(schema.notifications.userId, request.session!.userId),
          inArray(schema.notifications.id, ids),
          isNull(schema.notifications.readAt),
        ),
      )
      .returning({ id: schema.notifications.id });
    return { read: read.map((r) => r.id) };
  });
}
