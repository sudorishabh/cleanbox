import { schema, type Database } from "@clearbox/db";
import { lt } from "drizzle-orm";

/** Deletes sessions past their expiry. Returns how many were removed. */
export async function purgeExpiredSessions(db: Database, now = new Date()): Promise<number> {
  const deleted = await db
    .delete(schema.sessions)
    .where(lt(schema.sessions.expiresAt, now))
    .returning({ userId: schema.sessions.userId });
  return deleted.length;
}
