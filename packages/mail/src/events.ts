import type { Redis } from "ioredis";

/**
 * Live updates for the web app (design §1). Events carry ids only, never content: the
 * app refetches what changed. Each user has a Redis stream, so a reconnecting browser
 * can replay what it missed with Last-Event-ID.
 */
export type UserEvent =
  | { type: "threads.changed"; threadIds: string[]; removedIds: string[] }
  | { type: "mailbox.updated"; mailboxId: string }
  | { type: "notification.created"; notificationId: string };

export const eventStreamKey = (userId: string) => `cb:events:${userId}`;
/** Roughly the last few minutes of events for an active user. */
const STREAM_MAX = 500;
const STREAM_TTL_SECONDS = 60 * 60;

export async function publishEvent(redis: Redis, userId: string, event: UserEvent) {
  const key = eventStreamKey(userId);
  await redis.pipeline().xadd(key, "MAXLEN", "~", STREAM_MAX, "*", "event", JSON.stringify(event)).expire(key, STREAM_TTL_SECONDS).exec();
}
