import { schema, type Database } from "@clearbox/db";
import { hmacSha256, randomToken } from "@clearbox/shared/crypto";
import { and, eq, gt } from "drizzle-orm";
import { randomBytes } from "node:crypto";

const DAY_MS = 24 * 60 * 60 * 1000;
export const SLIDING_MS = 30 * DAY_MS;
export const ABSOLUTE_MS = 90 * DAY_MS;
/** last_seen_at is written at most this often, so reads don't turn into writes. */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export interface ActiveSession {
  idHash: Buffer;
  userId: string;
  csrfToken: string;
  expiresAt: Date;
  /** True when expiry moved, so the cookie should be re-sent with the new lifetime. */
  renewed: boolean;
}

/** Keyed hash: a leaked sessions table can't be turned into working cookies. */
const hashId = (secret: string, raw: string) => hmacSha256(secret, raw);
const csrfFrom = (secret: Buffer) => secret.toString("base64url");
const nextExpiry = (now: number, createdAt: number) => new Date(Math.min(now + SLIDING_MS, createdAt + ABSOLUTE_MS));

export async function createSession(db: Database, sessionSecret: string, userId: string, now = new Date()) {
  const raw = randomToken(32);
  const csrfSecret = randomBytes(32);
  const expiresAt = nextExpiry(now.getTime(), now.getTime());
  await db.insert(schema.sessions).values({
    idHash: hashId(sessionSecret, raw),
    userId,
    csrfSecret,
    createdAt: now,
    lastSeenAt: now,
    expiresAt,
  });
  return { cookieValue: raw, csrfToken: csrfFrom(csrfSecret), expiresAt };
}

export async function resolveSession(
  db: Database,
  sessionSecret: string,
  raw: string,
  now = new Date(),
): Promise<ActiveSession | null> {
  if (raw.length < 20 || raw.length > 100) return null;
  const idHash = hashId(sessionSecret, raw);
  const [row] = await db
    .select()
    .from(schema.sessions)
    .where(and(eq(schema.sessions.idHash, idHash), gt(schema.sessions.expiresAt, now)))
    .limit(1);
  if (!row) return null;

  let expiresAt = row.expiresAt;
  let renewed = false;
  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    expiresAt = nextExpiry(now.getTime(), row.createdAt.getTime());
    renewed = expiresAt.getTime() !== row.expiresAt.getTime();
    await db
      .update(schema.sessions)
      .set({ lastSeenAt: now, expiresAt })
      .where(eq(schema.sessions.idHash, idHash));
  }
  return { idHash, userId: row.userId, csrfToken: csrfFrom(row.csrfSecret), expiresAt, renewed };
}

export async function destroySession(db: Database, idHash: Buffer): Promise<void> {
  await db.delete(schema.sessions).where(eq(schema.sessions.idHash, idHash));
}
