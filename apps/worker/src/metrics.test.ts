import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkerMetrics } from "./metrics";

const redisUrl = process.env.TEST_REDIS_URL;
const TOKEN = "w".repeat(40);

describe.skipIf(!redisUrl)("worker metrics (integration)", () => {
  let connection: Redis;
  let queue: Queue;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    connection = new Redis(redisUrl!, { maxRetriesPerRequest: null });
    await connection.flushdb();
    queue = new Queue("metrics-test", { connection });
    await queue.add("job", { mailboxId: "0194a0c0-0000-7000-8000-000000000001" });
    server = await createWorkerMetrics([queue]).serve(0, TOKEN, "127.0.0.1");
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  afterAll(async () => {
    server?.close();
    await queue?.close();
    await connection?.quit();
  });

  it("serves queue depth and process metrics with the token only", async () => {
    expect((await fetch(`${base}/metrics`)).status).toBe(401);
    expect((await fetch(`${base}/metrics`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await fetch(`${base}/other`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    const res = await fetch(`${base}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toMatch(/clearbox_worker_queue_jobs\{queue="metrics-test",state="waiting"\} 1/);
    expect(body).toContain("clearbox_worker_process_resident_memory_bytes");
    expect(body).not.toContain("0194a0c0");
  });
});
