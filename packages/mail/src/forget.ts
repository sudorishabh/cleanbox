import type { Redis } from "ioredis";

/** Every id that a Redis key of the user's can carry. */
export interface UserIds {
  userId: string;
  mailboxIds: string[];
  threadIds: string[];
  messageIds: string[];
}

/**
 * Deletes every Clearbox key in Redis that belongs to the user: cached bodies, summaries
 * and suggested replies, undo snapshots, search parses, live events, pending edits and sync
 * locks. Keys carry their ids as `:`-separated parts, and ids are UUIDs, so a key belongs
 * to the user when any part is one of theirs. One scan covers the keyspace.
 */
export async function forgetUser(redis: Redis, ids: UserIds): Promise<number> {
  const mine = new Set([ids.userId, ...ids.mailboxIds, ...ids.threadIds, ...ids.messageIds]);
  let cursor = "0";
  let deleted = 0;
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", "cb:*", "COUNT", 1000);
    cursor = next;
    const theirs = keys.filter((k) => k.split(":").some((part) => mine.has(part)));
    if (theirs.length) deleted += await redis.del(...theirs);
  } while (cursor !== "0");
  return deleted;
}
