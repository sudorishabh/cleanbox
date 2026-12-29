import { schema, type Database } from "@clearbox/db";
import type { Redis } from "ioredis";
import { publishEvent } from "./events";

export type NotificationKind = (typeof schema.notifications.$inferInsert)["kind"];

/** Saves a notification (a kind and a thread link, no content) and tells the web app. */
export async function notify(
  deps: { db: Database; redis?: Redis },
  userId: string,
  kind: NotificationKind,
  threadId: string | null = null,
): Promise<string> {
  const [row] = await deps.db.insert(schema.notifications).values({ userId, kind, threadId }).returning({ id: schema.notifications.id });
  if (deps.redis) await publishEvent(deps.redis, userId, { type: "notification.created", notificationId: row!.id });
  return row!.id;
}
