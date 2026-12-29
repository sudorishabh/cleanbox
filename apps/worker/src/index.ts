import { createOpenAiProvider } from "@clearbox/ai";
import { createDb } from "@clearbox/db";
import {
  ACTION_ATTEMPTS,
  CLASSIFY_ATTEMPTS,
  classifyBackoff,
  countBackfill,
  countBackfillDone,
  createClassifyQueue,
  createInvitationQueue,
  EXPORT_ATTEMPTS,
  failExportJob,
  runExportJob,
  createSendQueue,
  createSyncQueue,
  failActionJob,
  failClassifyJob,
  failSendJob,
  failSyncJob,
  fireDueTimers,
  INVITATION_ATTEMPTS,
  mailboxesToPoll,
  overdueSends,
  pushProviders,
  renewWatches,
  runActionJob,
  runClassifyJob,
  runInvitationJob,
  runSendJob,
  runSyncJob,
  sendBackoff,
  syncBackoff,
  type ActionJob,
  type ClassifyJob,
  type ExportJob,
  type InvitationJob,
  type SendJob,
  type SyncJob,
  purgeBriefings,
} from "@clearbox/mail";
import { createGmailProvider, createOutlookProvider } from "@clearbox/providers";
import { MAINTENANCE_JOBS, QUEUES, TIMER_JOBS } from "@clearbox/shared";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import type { Server } from "node:http";
import pino from "pino";
import { loadConfig } from "./config";
import { createClassifyProcessor } from "./jobs/classify";
import { pollMailboxes } from "./jobs/poll";
import { createRetryingProcessor } from "./jobs/retrying";
import { purgeExpiredSessions } from "./maintenance/purge-sessions";
import { createWorkerMetrics } from "./metrics";
import { createSyncProcessor } from "./sync/processor";

const config = loadConfig();
// Logs hold ids, counts, durations and error codes only (§7).
const log = pino({ level: config.logLevel, base: { service: "worker" } });
const { db, close } = createDb(config.databaseUrl, { max: 10 });
// BullMQ workers block on Redis, so they need maxRetriesPerRequest: null.
const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });

const providers = {
  ...(config.googleMail ? { gmail: createGmailProvider(config.googleMail) } : {}),
  ...(config.microsoft ? { outlook: createOutlookProvider(config.microsoft) } : {}),
};
const canReachMail = Object.keys(providers).length > 0;
if (!config.googleMail) log.warn("GOOGLE_MAIL_CLIENT_ID is not set: Gmail mailboxes won't sync");
if (!config.microsoft) log.warn("MS_CLIENT_ID is not set: Outlook mailboxes won't sync");
const pushOn = pushProviders(config.push).filter((p) => p in providers);
const classifyQueue = createClassifyQueue(connection);
const invitationQueue = createInvitationQueue(connection);
// Without OPENAI_API_KEY, rules and signals sort everything and no thread is queued for AI.
const llm = config.ai.enabled ? createOpenAiProvider({ apiKey: config.ai.apiKey!, project: config.ai.project }) : null;
if (!llm) log.warn("OPENAI_API_KEY is not set: mail is sorted by rules and signals only");
const syncDeps = {
  db,
  redis: connection,
  providers,
  tokenKeys: config.tokenKeys,
  contentKeys: config.contentKeys,
  defaultSyncDays: config.initialSyncDays,
  readInvitations: (jobs: InvitationJob[]) => invitationQueue.enqueue(jobs),
  ...(llm
    ? {
        classify: async (threadIds: string[], o: { backfill: boolean; mailboxId: string; userId: string }) => {
          await classifyQueue.enqueue(threadIds.map((threadId) => ({ threadId, mailboxId: o.mailboxId, userId: o.userId, backfill: o.backfill })));
          if (o.backfill) await countBackfill(connection, o.mailboxId, threadIds.length);
        },
      }
    : {}),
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
await maintenanceQueue.upsertJobScheduler(
  MAINTENANCE_JOBS.purgeAiData,
  { pattern: "45 3 * * *", tz: "UTC" },
  { name: MAINTENANCE_JOBS.purgeAiData, opts: scheduled },
);
// Schedulers live in Redis, so one switched off by configuration is removed, not just skipped.
if (canReachMail) {
  await maintenanceQueue.upsertJobScheduler(MAINTENANCE_JOBS.pollMailboxes, { every: 60_000 }, { name: MAINTENANCE_JOBS.pollMailboxes, opts: scheduled });
} else {
  await maintenanceQueue.removeJobScheduler(MAINTENANCE_JOBS.pollMailboxes);
}
if (pushOn.length > 0) {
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
      case MAINTENANCE_JOBS.purgeAiData: {
        const briefings = await purgeBriefings(db, new Date());
        log.info({ job: job.name, briefings }, "maintenance job done");
        return { briefings };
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
        const counts = await renewWatches(syncDeps, config.push);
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

// ---------- Timers ----------
// Snoozes, follow-ups and waits need no mail access, so they run whatever is configured.
const timersQueue = new Queue(QUEUES.timers, { connection });
await timersQueue.upsertJobScheduler(TIMER_JOBS.fireDueTimers, { every: 30_000 }, { name: TIMER_JOBS.fireDueTimers, opts: scheduled });
const timers = new Worker(
  QUEUES.timers,
  async (job) => {
    if (job.name !== TIMER_JOBS.fireDueTimers) throw new Error(`Unknown timer job: ${job.name}`);
    const counts = await fireDueTimers({ db, redis: connection }, new Date());
    if (counts.woken || counts.followUpsDue || counts.statusesChanged) log.info({ job: job.name, ...counts }, "timers fired");
    return counts;
  },
  { connection, concurrency: 1 },
);
timers.on("failed", (job, err) => {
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

// ---------- Invitations, into meetings ----------
const invitations = createRetryingProcessor<InvitationJob>({
  name: "invitation",
  run: (data) => runInvitationJob(syncDeps, data),
  // A meeting card that couldn't be read is missed, not wrong; the email still shows the invitation.
  fail: async () => {},
  ids: (data) => ({ mailboxId: data.mailboxId, threadId: data.threadId }),
  attempts: INVITATION_ATTEMPTS,
  log,
});
const invitationWorker = new Worker<InvitationJob>(QUEUES.calendar, (job) => invitations.process(job), {
  connection,
  concurrency: 2,
  settings: { backoffStrategy: (attemptsMade, _type, err) => syncBackoff(attemptsMade, err) },
});
invitationWorker.on("failed", (job, err) => {
  invitations.failed(job, err).catch((e: Error) => log.error({ type: e.name }, "recording an invitation failure failed"));
});

// ---------- Data exports ----------
const dataExports = createRetryingProcessor<ExportJob>({
  name: "export",
  run: (data) => runExportJob(syncDeps, data),
  fail: (data) => failExportJob(connection, data),
  ids: (data) => ({ userId: data.userId, exportId: data.exportId }),
  attempts: EXPORT_ATTEMPTS,
  log,
});
const exportWorker = new Worker<ExportJob>(QUEUES.export, (job) => dataExports.process(job), { connection, concurrency: 1 });
exportWorker.on("failed", (job, err) => {
  dataExports.failed(job, err).catch((e: Error) => log.error({ type: e.name }, "recording an export failure failed"));
});

// ---------- AI classification ----------
let classifyWorker: Worker<ClassifyJob> | null = null;
if (llm) {
  const classifyDeps = { ...syncDeps, llm, ai: config.ai, bodyTtlSeconds: config.bodyCacheTtlSeconds };
  const classify = createClassifyProcessor({
    run: (data) => runClassifyJob(classifyDeps, data),
    fail: (data) => failClassifyJob(classifyDeps, data),
    backfillDone: (data) => countBackfillDone(connection, data.mailboxId),
    pause: (ms) => classifyWorker!.rateLimit(ms),
    redis: connection,
    perUserPerMinute: config.ai.classifyMaxPerMinutePerUser,
    attempts: CLASSIFY_ATTEMPTS,
    log,
  });
  classifyWorker = new Worker<ClassifyJob>(QUEUES.classify, (job, token) => classify.process(job, token), {
    connection,
    concurrency: 4,
    // AI_CLASSIFY_MAX_PER_MINUTE across every user.
    limiter: { max: config.ai.classifyMaxPerMinute, duration: 60_000 },
    settings: { backoffStrategy: (attemptsMade, _type, err) => classifyBackoff(attemptsMade, err) },
  });
  classifyWorker.on("failed", (job, err) => {
    classify.failed(job, err).catch((e: Error) => log.error({ type: e.name }, "recording a classification failure failed"));
  });
}

// ---------- Metrics (only with METRICS_TOKEN) ----------
const metricQueues = config.metrics ? Object.values(QUEUES).map((name) => new Queue(name, { connection })) : [];
let metricsServer: Server | null = null;
if (config.metrics) {
  const m = createWorkerMetrics(metricQueues);
  for (const w of [maintenance, timers, syncWorker, actionWorker, sendWorker, invitationWorker, exportWorker, classifyWorker]) if (w) m.track(w);
  // A developer machine keeps the port to itself, as the API does.
  metricsServer = await m.serve(config.metrics.port, config.metrics.token, config.env === "production" ? "0.0.0.0" : "127.0.0.1");
}

log.info(
  {
    queues: [QUEUES.maintenance, QUEUES.timers, QUEUES.sync, QUEUES.providerActions, QUEUES.send, QUEUES.calendar, QUEUES.export, ...(llm ? [QUEUES.classify] : [])],
    metrics: config.metrics ? { port: config.metrics.port } : false,
    providers: Object.keys(providers),
    push: pushOn,
    ai: llm ? { model: config.ai.fast.model, effort: config.ai.fast.effort } : false,
  },
  "worker started",
);

const shutdown = async (signal: string) => {
  log.info({ signal }, "shutting down");
  // close() waits for running jobs to finish.
  await Promise.all([maintenance.close(), timers.close(), syncWorker.close(), actionWorker.close(), sendWorker.close(), invitationWorker.close(), exportWorker.close(), classifyWorker?.close()]);
  await Promise.all([maintenanceQueue.close(), timersQueue.close(), syncQueue.close(), sendQueue.close(), classifyQueue.close(), invitationQueue.close(), ...metricQueues.map((q) => q.close())]);
  metricsServer?.close();
  await Promise.allSettled([close(), connection.quit()]);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
