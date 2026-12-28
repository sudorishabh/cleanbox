import { createDb } from "@clearbox/db";
import { createSyncQueue, failSyncJob, runSyncJob, syncBackoff, type SyncJob } from "@clearbox/mail";
import { createGmailProvider } from "@clearbox/providers";
import { MAINTENANCE_JOBS, QUEUES } from "@clearbox/shared";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { loadConfig } from "./config";
import { purgeExpiredSessions } from "./maintenance/purge-sessions";
import { createSyncProcessor } from "./sync/processor";

const config = loadConfig();
// Logs hold ids, counts, durations and error codes only (§7).
const log = pino({ level: config.logLevel, base: { service: "worker" } });
const { db, close } = createDb(config.databaseUrl, { max: 10 });
// BullMQ workers block on Redis, so they need maxRetriesPerRequest: null.
const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });

// ---------- Maintenance ----------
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

// ---------- Sync ----------
const providers = config.googleMail ? { gmail: createGmailProvider(config.googleMail) } : {};
if (!config.googleMail) log.warn("GOOGLE_MAIL_CLIENT_ID is not set: Gmail mailboxes won't sync");
const syncDeps = { db, redis: connection, providers, tokenKeys: config.tokenKeys, contentKeys: config.contentKeys };
const syncQueue = createSyncQueue(connection);
const sync = createSyncProcessor({
  run: (job, token) => runSyncJob(syncDeps, job, token),
  enqueue: (job) => syncQueue.enqueue(job),
  fail: (job, token) => failSyncJob(syncDeps, job, token),
  log,
});
const syncWorker = new Worker<SyncJob>(QUEUES.sync, (job) => sync.process(job), {
  connection,
  // Different mailboxes in parallel; the lock keeps each mailbox to one page at a time.
  concurrency: 4,
  settings: { backoffStrategy: (attemptsMade, _type, err) => syncBackoff(attemptsMade, err) },
});
syncWorker.on("failed", (job, err) => {
  sync.failed(job, err).catch((e: Error) => log.error({ type: e.name }, "recording a sync failure failed"));
});

log.info({ queues: [QUEUES.maintenance, QUEUES.sync], providers: Object.keys(providers) }, "worker started");

const shutdown = async (signal: string) => {
  log.info({ signal }, "shutting down");
  // close() waits for running jobs to finish.
  await Promise.all([maintenance.close(), syncWorker.close()]);
  await Promise.all([maintenanceQueue.close(), syncQueue.close()]);
  await Promise.allSettled([close(), connection.quit()]);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
