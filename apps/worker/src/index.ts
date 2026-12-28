import { createDb } from "@clearbox/db";
import { MAINTENANCE_JOBS, QUEUES } from "@clearbox/shared";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { loadConfig } from "./config";
import { purgeExpiredSessions } from "./maintenance/purge-sessions";

const config = loadConfig();
// Logs hold ids, counts, durations and error codes only (§7).
const log = pino({ level: config.LOG_LEVEL, base: { service: "worker" } });
const { db, close } = createDb(config.DATABASE_URL, { max: 5 });
// BullMQ workers block on Redis, so they need maxRetriesPerRequest: null.
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

const maintenanceQueue = new Queue(QUEUES.maintenance, { connection });
await maintenanceQueue.upsertJobScheduler(
  MAINTENANCE_JOBS.purgeExpiredSessions,
  { pattern: "15 3 * * *", tz: "UTC" },
  { name: MAINTENANCE_JOBS.purgeExpiredSessions, opts: { removeOnComplete: 50, removeOnFail: 200 } },
);

const maintenance = new Worker(
  QUEUES.maintenance,
  async (job) => {
    switch (job.name) {
      case MAINTENANCE_JOBS.purgeExpiredSessions: {
        const removed = await purgeExpiredSessions(db);
        log.info({ job: job.name, removed }, "maintenance job done");
        return { removed };
      }
      default:
        throw new Error(`Unknown maintenance job: ${job.name}`);
    }
  },
  { connection, concurrency: 1 },
);

maintenance.on("failed", (job, err) => {
  log.error({ job: job?.name, jobId: job?.id, type: err.name }, "job failed");
});

log.info({ queues: [QUEUES.maintenance] }, "worker started");

const shutdown = async (signal: string) => {
  log.info({ signal }, "shutting down");
  // close() waits for running jobs to finish.
  await maintenance.close();
  await maintenanceQueue.close();
  await Promise.allSettled([close(), connection.quit()]);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
