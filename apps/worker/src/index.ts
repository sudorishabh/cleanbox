import { createDb } from "@clearbox/db";
import {
  ACTION_ATTEMPTS,
  createSendQueue,
  createSyncQueue,
  failActionJob,
  failSendJob,
  failSyncJob,
  mailboxesToPoll,
  overdueSends,
  renewWatches,
  runActionJob,
  runSendJob,
  runSyncJob,
  sendBackoff,
  syncBackoff,
  type ActionJob,
  type SendJob,
  type SyncJob,
} from "@clearbox/mail";
import { createGmailProvider } from "@clearbox/providers";
import { MAINTENANCE_JOBS, QUEUES } from "@clearbox/shared";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { loadConfig } from "./config";
import { pollMailboxes } from "./jobs/poll";
import { createRetryingProcessor } from "./jobs/retrying";
import { purgeExpiredSessions } from "./maintenance/purge-sessions";
import { createSyncProcessor } from "./sync/processor";

const config = loadConfig();
// Logs hold ids, counts, durations and error codes only (§7).
const log = pino({ level: config.logLevel, base: { service: "worker" } });
const { db, close } = createDb(config.databaseUrl, { max: 10 });
// BullMQ workers block on Redis, so they need maxRetriesPerRequest: null.
const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });

const providers = config.googleMail ? { gmail: createGmailProvider(config.googleMail) } : {};
const canReachMail = Object.keys(providers).length > 0;
if (!canReachMail) log.warn("GOOGLE_MAIL_CLIENT_ID is not set: Gmail mailboxes won't sync");
const syncDeps = {
  db,
  redis: connection,
  providers,
  tokenKeys: config.tokenKeys,
  contentKeys: config.contentKeys,
  defaultSyncDays: config.initialSyncDays,
};
const syncQueue = createSyncQueue(connection);
const sendQueue = createSendQueue(connection);

// ---------- Maintenance ----------
const maintenanceQueue = new Queue(QUEUES.maintenance, { connection });
const scheduled = { removeOnComplete: 50, removeOnFail: 200 };
await maintenanceQueue.upsertJobScheduler(
  MAINTENANCE_JOBS.purgeExpiredSessions,
  { pattern: "15 3 * * *", tz: "UTC" },
  { name: MAINTENANCE_JOBS.purgeExpiredSessions, opts: scheduled },
);
// Schedulers live in Redis, so one switched off by configuration is removed, not just skipped.
if (canReachMail) {
  await maintenanceQueue.upsertJobScheduler(MAINTENANCE_JOBS.pollMailboxes, { every: 60_000 }, { name: MAINTENANCE_JOBS.pollMailboxes, opts: scheduled });
} else {
  await maintenanceQueue.removeJobScheduler(MAINTENANCE_JOBS.pollMailboxes);
}
if (canReachMail && config.pubsubTopic) {
  await maintenanceQueue.upsertJobScheduler(
    MAINTENANCE_JOBS.renewWatches,
    { pattern: "30 4 * * *", tz: "UTC" },
    { name: MAINTENANCE_JOBS.renewWatches, opts: scheduled },
  );
} else {
  await maintenanceQueue.removeJobScheduler(MAINTENANCE_JOBS.renewWatches);
}

const maintenance = new Worker(
  QUEUES.maintenance,
  async (job) => {
    switch (job.name) {
      case MAINTENANCE_JOBS.purgeExpiredSessions: {
        const removed = await purgeExpiredSessions(db);
        log.info({ job: job.name, removed }, "maintenance job done");
        return { removed };
      }
      case MAINTENANCE_JOBS.pollMailboxes: {
        const counts = await pollMailboxes({
          mailboxesToPoll: () => mailboxesToPoll(db),
          overdueSends: (before) => overdueSends({ db }, before),
          enqueueSync: (j) => syncQueue.enqueue(j),
          scheduleSend: (j, at) => sendQueue.schedule(j, at, config.sendLaterMaxAttempts),
        });
        log.debug({ job: job.name, ...counts }, "maintenance job done");
        return counts;
      }
      case MAINTENANCE_JOBS.renewWatches: {
        const counts = await renewWatches(syncDeps, config.pubsubTopic!);
        log.info({ job: job.name, ...counts }, "maintenance job done");
        return counts;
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

// ---------- Thread edits, to the provider ----------
const actions = createRetryingProcessor<ActionJob>({
  name: "provider action",
  run: (data) => runActionJob(syncDeps, data),
  fail: (data) => failActionJob(syncDeps, data),
  ids: (data) => ({ mailboxId: data.mailboxId, threadId: data.threadId }),
  attempts: ACTION_ATTEMPTS,
  log,
});
const actionWorker = new Worker<ActionJob>(QUEUES.providerActions, (job) => actions.process(job), {
  connection,
  concurrency: 4,
  settings: { backoffStrategy: (attemptsMade, _type, err) => syncBackoff(attemptsMade, err) },
});
actionWorker.on("failed", (job, err) => {
  actions.failed(job, err).catch((e: Error) => log.error({ type: e.name }, "recording a provider action failure failed"));
});

// ---------- Send later ----------
const sends = createRetryingProcessor<SendJob>({
  name: "scheduled send",
  run: (data) => runSendJob(syncDeps, data),
  fail: (data, code) => failSendJob(syncDeps, data, code),
  ids: (data) => ({ scheduledSendId: data.scheduledSendId }),
  attempts: config.sendLaterMaxAttempts,
  log,
});
const sendWorker = new Worker<SendJob>(QUEUES.send, (job) => sends.process(job), {
  connection,
  concurrency: 2,
  settings: { backoffStrategy: (attemptsMade, _type, err) => sendBackoff(attemptsMade, err) },
});
sendWorker.on("failed", (job, err) => {
  sends.failed(job, err).catch((e: Error) => log.error({ type: e.name }, "recording a send failure failed"));
});

log.info(
  {
    queues: [QUEUES.maintenance, QUEUES.sync, QUEUES.providerActions, QUEUES.send],
    providers: Object.keys(providers),
    push: Boolean(config.pubsubTopic),
  },
  "worker started",
);

const shutdown = async (signal: string) => {
  log.info({ signal }, "shutting down");
  // close() waits for running jobs to finish.
  await Promise.all([maintenance.close(), syncWorker.close(), actionWorker.close(), sendWorker.close()]);
  await Promise.all([maintenanceQueue.close(), syncQueue.close(), sendQueue.close()]);
  await Promise.allSettled([close(), connection.quit()]);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
