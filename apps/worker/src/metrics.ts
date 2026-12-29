import { safeEqual, sha256 } from "@clearbox/shared/crypto";
import type { Queue, Worker } from "bullmq";
import { createServer, type Server } from "node:http";
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

const QUEUE_STATES = ["waiting", "active", "delayed", "failed"] as const;

/**
 * Job outcomes and durations per queue, queue depth, and process metrics, for any
 * Prometheus-compatible reader. Labels are queue names and outcomes only: no ids, no content.
 */
export function createWorkerMetrics(queues: Queue[]) {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: "clearbox_worker_" });
  const jobs = new Counter({
    name: "clearbox_worker_jobs_total",
    help: "Job attempts by queue and outcome",
    labelNames: ["queue", "outcome"] as const,
    registers: [registry],
  });
  const duration = new Histogram({
    name: "clearbox_worker_job_duration_seconds",
    help: "Time a job attempt took, by queue",
    labelNames: ["queue"] as const,
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120],
    registers: [registry],
  });
  new Gauge({
    name: "clearbox_worker_queue_jobs",
    help: "Jobs in each queue by state, read when scraped",
    labelNames: ["queue", "state"] as const,
    registers: [registry],
    async collect() {
      for (const queue of queues) {
        const counts = await queue.getJobCounts(...QUEUE_STATES);
        for (const state of QUEUE_STATES) this.set({ queue: queue.name, state }, counts[state] ?? 0);
      }
    },
  });

  const observe = (queue: string, outcome: "completed" | "failed", job?: { processedOn?: number; finishedOn?: number }) => {
    jobs.inc({ queue, outcome });
    if (job?.processedOn && job.finishedOn) duration.observe({ queue }, (job.finishedOn - job.processedOn) / 1000);
  };

  return {
    registry,
    /** Counts every attempt the worker finishes. */
    track(worker: Worker) {
      worker.on("completed", (job) => observe(worker.name, "completed", job));
      worker.on("failed", (job) => observe(worker.name, "failed", job));
    },
    /** GET /metrics with `Authorization: Bearer <token>`; anything else is refused. */
    serve(port: number, token: string, host: string): Promise<Server> {
      const server = createServer((req, res) => {
        void (async () => {
          if (req.method !== "GET" || req.url !== "/metrics") {
            res.writeHead(404).end();
            return;
          }
          const given = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? "";
          if (!safeEqual(sha256(given), sha256(token))) {
            res.writeHead(401).end();
            return;
          }
          const body = await registry.metrics();
          res.writeHead(200, { "content-type": registry.contentType, "cache-control": "no-store" }).end(body);
        })().catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
      });
      return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
    },
  };
}
