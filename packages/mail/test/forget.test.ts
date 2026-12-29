import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forgetUser } from "../src";

const redisUrl = process.env.TEST_REDIS_URL;

describe.skipIf(!redisUrl)("forgetting a user in Redis (integration)", () => {
  let redis: Redis;
  beforeAll(() => {
    redis = new Redis(redisUrl!);
  });
  afterAll(() => redis?.quit());

  it("deletes every key that carries one of the user's ids, and nobody else's", async () => {
    await redis.flushdb();
    const ids = {
      userId: "0194a0c0-0000-7000-8000-0000000000u1",
      mailboxIds: ["0194a0c0-0000-7000-8000-0000000000m1"],
      threadIds: ["0194a0c0-0000-7000-8000-0000000000t1"],
      messageIds: ["0194a0c0-0000-7000-8000-0000000000g1"],
    };
    const other = "0194a0c0-0000-7000-8000-0000000000u2";
    const theirs = [
      `cb:body:${ids.messageIds[0]}`,
      `cb:ai:summary:${ids.threadIds[0]}:msg`,
      `cb:ai:replies:${ids.threadIds[0]}:msg:concise`,
      `cb:undo:${ids.threadIds[0]}`,
      `cb:ai:search:${ids.userId}:digest`,
      `cb:events:${ids.userId}`,
      `cb:pending:${ids.mailboxIds[0]}:provider-thread`,
      `cb:lock:sync:${ids.mailboxIds[0]}`,
      `cb:ai:progress:${ids.mailboxIds[0]}`,
    ];
    const kept = [`cb:events:${other}`, `cb:ai:search:${other}:digest`, "rl:127.0.0.1", "bull:sync:1"];
    for (const k of [...theirs, ...kept]) await redis.set(k, "1");

    expect(await forgetUser(redis, ids)).toBe(theirs.length);
    expect((await redis.keys("*")).sort()).toEqual([...kept].sort());
  });
});
