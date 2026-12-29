import { LlmError } from "@clearbox/ai";
import type { ClassifyJob } from "@clearbox/mail";
import { DelayedError, RateLimitError, UnrecoverableError } from "bullmq";
import type { Redis } from "ioredis";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { createClassifyProcessor } from "./classify";

/** Just enough of ioredis for the per-user counter. */
function fakeRedis() {
  const counts = new Map<string, number>();
  const redis = {
    multi() {
      const ops: string[] = [];
      const chain = {
        incr(key: string) {
          ops.push(key);
          return chain;
        },
        expire() {
          return chain;
        },
        async exec() {
          const key = ops[0]!;
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return [[null, counts.get(key)], [null, 1]];
        },
      };
      return chain;
    },
  };
  return { redis: redis as unknown as Redis, counts };
}

const data: ClassifyJob = { threadId: "t1", mailboxId: "m1", userId: "u1" };
const NOW = Date.UTC(2026, 11, 28, 12, 0, 30);

function setup(run: () => Promise<"classified">, perUserPerMinute = 5) {
  const { redis, counts } = fakeRedis();
  const deps = {
    run: vi.fn(run),
    fail: vi.fn(async () => {}),
    backfillDone: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    redis,
    perUserPerMinute,
    attempts: 5,
    now: () => NOW,
    log: pino({ level: "silent" }),
  };
  const job = (over: Partial<{ data: ClassifyJob; attemptsMade: number }> = {}) => ({
    id: "j1",
    data,
    attemptsMade: 0,
    opts: { attempts: 5 },
    moveToDelayed: vi.fn(async () => {}),
    ...over,
  });
  return { deps, counts, job, processor: createClassifyProcessor(deps) };
}

describe("classify processor", () => {
  it("runs the job and counts a first-sync job toward progress", async () => {
    const { deps, processor, job } = setup(async () => "classified");
    expect(await processor.process(job())).toEqual({ outcome: "classified" });
    expect(deps.backfillDone).not.toHaveBeenCalled();
    await processor.process(job({ data: { ...data, backfill: true } }));
    expect(deps.backfillDone).toHaveBeenCalledOnce();
  });

  it("holds one user's jobs to the per-user rate, until the next minute", async () => {
    const { deps, processor, job } = setup(async () => "classified", 2);
    await processor.process(job());
    await processor.process(job());
    const third = job();
    await expect(processor.process(third, "token")).rejects.toBeInstanceOf(DelayedError);
    expect(deps.run).toHaveBeenCalledTimes(2);
    const [at, token] = third.moveToDelayed.mock.calls[0]! as unknown as [number, string];
    expect(token).toBe("token");
    expect(at).toBeGreaterThanOrEqual(Date.UTC(2026, 11, 28, 12, 1, 0));
    expect(at).toBeLessThan(Date.UTC(2026, 11, 28, 12, 1, 5));
    // Another user isn't held back.
    await processor.process(job({ data: { ...data, userId: "u2" } }));
    expect(deps.run).toHaveBeenCalledTimes(3);
  });

  it("pauses the queue for OpenAI's retry-after on a 429", async () => {
    const { deps, processor, job } = setup(() => Promise.reject(new LlmError("rate_limited", 12_000, 429)));
    await expect(processor.process(job())).rejects.toBeInstanceOf(RateLimitError);
    expect(deps.pause).toHaveBeenCalledWith(12_000);
  });

  it("doesn't retry a refused key or request", async () => {
    const { processor, job } = setup(() => Promise.reject(new LlmError("auth", undefined, 401)));
    await expect(processor.process(job())).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it("marks the thread Unsure only after the last attempt", async () => {
    const error = new LlmError("unavailable", undefined, 503);
    const { deps, processor, job } = setup(() => Promise.reject(error));
    await expect(processor.process(job())).rejects.toBe(error);
    await processor.failed(job({ attemptsMade: 2 }), error);
    expect(deps.fail).not.toHaveBeenCalled();
    await processor.failed(job({ attemptsMade: 5, data: { ...data, backfill: true } }), error);
    expect(deps.fail).toHaveBeenCalledOnce();
    expect(deps.backfillDone).toHaveBeenCalledOnce();
    await processor.failed(job(), new UnrecoverableError("auth"));
    expect(deps.fail).toHaveBeenCalledTimes(2);
  });

  it("ignores a job that was only delayed or rate limited", async () => {
    const { deps, processor, job } = setup(async () => "classified");
    await processor.failed(job({ attemptsMade: 5 }), new DelayedError());
    await processor.failed(job({ attemptsMade: 5 }), new RateLimitError());
    expect(deps.fail).not.toHaveBeenCalled();
  });
});
