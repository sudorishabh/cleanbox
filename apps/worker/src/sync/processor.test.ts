import type { SyncJob, SyncRunResult } from "@clearbox/mail";
import { ProviderError } from "@clearbox/providers";
import { UnrecoverableError } from "bullmq";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { createSyncProcessor } from "./processor";

const data: SyncJob = { mailboxId: "m1", kind: "initial", since: "2026-10-01T00:00:00.000Z", processed: 0 };
const job = (over: { attemptsMade?: number } = {}) => ({ id: "j1", data, attemptsMade: over.attemptsMade ?? 0, opts: { attempts: 6 } });

function setup(run: () => Promise<SyncRunResult>) {
  const deps = { run: vi.fn(run), enqueue: vi.fn(async () => {}), fail: vi.fn(async () => {}), log: pino({ level: "silent" }) };
  return { deps, processor: createSyncProcessor(deps) };
}

describe("sync processor", () => {
  it("queues the next page with the chain's lock", async () => {
    const next = { ...data, pageToken: "p2", processed: 50, lock: "j1" };
    const { deps, processor } = setup(async () => ({ outcome: "next", next }));
    expect(await processor.process(job())).toEqual({ outcome: "next" });
    expect(deps.run).toHaveBeenCalledWith(data, "j1");
    expect(deps.enqueue).toHaveBeenCalledWith(next);
  });

  it("queues nothing when the sync is done or another one is running", async () => {
    for (const outcome of ["done", "busy", "missing", "disconnected"] as const) {
      const { deps, processor } = setup(async () => ({ outcome }));
      await processor.process(job());
      expect(deps.enqueue).not.toHaveBeenCalled();
    }
  });

  it("doesn't retry requests the provider rejected as invalid", async () => {
    const { processor } = setup(() => Promise.reject(new ProviderError("invalid-request", "threads.list returned 400")));
    await expect(processor.process(job())).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it("lets transient errors retry and gives up after the last attempt", async () => {
    const error = new ProviderError("transient", "threads.get returned 503");
    const { deps, processor } = setup(() => Promise.reject(error));
    await expect(processor.process(job())).rejects.toBe(error);

    await processor.failed(job({ attemptsMade: 2 }), error);
    expect(deps.fail).not.toHaveBeenCalled();
    await processor.failed(job({ attemptsMade: 6 }), error);
    expect(deps.fail).toHaveBeenCalledWith(data, "j1");
    await processor.failed(job({ attemptsMade: 1 }), new UnrecoverableError("invalid-request"));
    expect(deps.fail).toHaveBeenCalledTimes(2);
  });
});
