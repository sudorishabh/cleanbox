import { ProviderError } from "@clearbox/providers";
import { UnrecoverableError } from "bullmq";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { createRetryingProcessor } from "./retrying";

const data = { scheduledSendId: "s1" };
const job = (attemptsMade = 0) => ({ id: "j1", data, attemptsMade, opts: { attempts: 5 } });

function setup(run: () => Promise<string>) {
  const deps = {
    name: "scheduled send",
    run: vi.fn(run),
    fail: vi.fn(async () => {}),
    ids: (d: typeof data) => d,
    attempts: 5,
    log: pino({ level: "silent" }),
  };
  return { deps, processor: createRetryingProcessor(deps) };
}

describe("retrying processor", () => {
  it("returns the outcome", async () => {
    const { processor } = setup(async () => "sent");
    expect(await processor.process(job())).toEqual({ outcome: "sent" });
  });

  it("doesn't retry a request the provider rejected as invalid", async () => {
    const { processor } = setup(() => Promise.reject(new ProviderError("invalid-request", "drafts.send returned 400")));
    await expect(processor.process(job())).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it("hands over the error code only after the last attempt", async () => {
    const error = new ProviderError("transient", "drafts.send returned 503");
    const { deps, processor } = setup(() => Promise.reject(error));
    await expect(processor.process(job())).rejects.toBe(error);

    await processor.failed(job(3), error);
    expect(deps.fail).not.toHaveBeenCalled();
    await processor.failed(job(5), error);
    expect(deps.fail).toHaveBeenCalledWith(data, "transient");
    await processor.failed(job(1), new UnrecoverableError("invalid-request"));
    expect(deps.fail).toHaveBeenLastCalledWith(data, "invalid-request");
    await processor.failed(job(5), new Error("boom"));
    expect(deps.fail).toHaveBeenLastCalledWith(data, "unknown");
  });
});
