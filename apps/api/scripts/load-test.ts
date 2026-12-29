/**
 * Load test: one mailbox with 50,000 emails, read through a fake provider (no live calls).
 * Measures the first sync, the inbox list and counts through the real API routes, an
 * export, and the database size. Run by hand, never in CI:
 *
 *   LOAD_DATABASE_URL=postgres://clearbox:clearbox@localhost:5432/clearbox_test \
 *   LOAD_REDIS_URL=redis://localhost:6379/15 pnpm --filter @clearbox/api load-test
 *
 * The database must be a *_test one: it is wiped first. LOAD_EMAILS changes the size.
 */
import { createDb, schema } from "@clearbox/db";
import { resetTestDatabase } from "@clearbox/db/testing";
import { runExportJob, runSyncJob, startExport, takeExport, tokenColumns, type SyncJob } from "@clearbox/mail";
import type { MailProvider, ProviderMessageMeta } from "@clearbox/providers";
import { sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { v7 as uuidv7 } from "uuid";
import { buildApp } from "../src/app";
import { createSession } from "../src/auth/sessions";
import { loadConfig } from "../src/config";

const databaseUrl = process.env.LOAD_DATABASE_URL;
const redisUrl = process.env.LOAD_REDIS_URL ?? "redis://localhost:6379/15";
const EMAILS = Number(process.env.LOAD_EMAILS ?? 50_000);
const ME = "alex@example.com";
const NOW = new Date();
const DAY = 86_400_000;

if (!databaseUrl) {
  console.error("Set LOAD_DATABASE_URL to a database whose name ends in _test.");
  process.exit(1);
}

/** Deterministic, so runs compare: a small linear congruential generator. */
let seed = 42;
const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
const pick = <T>(items: readonly T[]) => items[Math.floor(rand() * items.length)]!;

const WORDS = ["budget", "review", "launch", "invoice", "travel", "contract", "hiring", "roadmap", "offsite", "renewal", "report", "survey"];
const people = Array.from({ length: 1500 }, (_, i) => ({ name: `Person ${i}`, email: `person${i}@company${i % 120}.com` }));
const lists = Array.from({ length: 80 }, (_, i) => ({ name: `Newsletter ${i}`, email: `news@letters${i}.com` }));

/** Threads of one to five messages until there are EMAILS messages, spread over 90 days. */
function generateMailbox(): Record<string, ProviderMessageMeta[]> {
  const threads: Record<string, ProviderMessageMeta[]> = {};
  let made = 0;
  for (let t = 0; made < EMAILS; t++) {
    const id = `t${t}`;
    const newsletter = rand() < 0.3;
    const sender = newsletter ? pick(lists) : pick(people);
    const size = newsletter ? 1 : Math.min(EMAILS - made, 1 + Math.floor(rand() * 5));
    const start = NOW.getTime() - rand() * 90 * DAY;
    const subject = `${pick(WORDS)} ${pick(WORDS)} #${t}`;
    threads[id] = Array.from({ length: size }, (_, i) => {
      const fromMe = !newsletter && i % 2 === 1;
      const read = rand() < 0.8;
      return {
        providerMessageId: `${id}-m${i}`,
        providerThreadId: id,
        subject: i === 0 ? subject : `Re: ${subject}`,
        snippet: `About the ${pick(WORDS)}: can we look at the ${pick(WORDS)} next week?`,
        from: fromMe ? { name: "Alex", email: ME } : sender,
        to: [fromMe ? sender : { email: ME }],
        cc: [],
        sentAt: new Date(start + i * 3_600_000),
        sentByUser: fromMe,
        labels: fromMe ? ["SENT"] : read ? ["INBOX"] : ["INBOX", "UNREAD"],
        inInbox: !fromMe,
        isSpam: false,
        isRead: fromMe || read,
        isStarred: rand() < 0.02,
        attachments: rand() < 0.1 ? [{ filename: "notes.pdf", mimeType: "application/pdf", sizeBytes: 120_000 }] : [],
        automated: newsletter,
        hasCalendarPart: false,
        ...(newsletter ? { listUnsubscribe: { mailto: sender.email, oneClick: false } } : {}),
      } satisfies ProviderMessageMeta;
    });
    made += size;
  }
  return threads;
}

/** Only what a first sync calls; anything else would be a bug in the test. */
function fakeProvider(threads: Record<string, ProviderMessageMeta[]>): MailProvider {
  const ids = Object.keys(threads);
  return {
    provider: "gmail",
    scopes: [],
    requiredScopes: [],
    currentCursor: async () => "history-1",
    async listThreadIds(_ctx, { pageToken, pageSize }) {
      const start = pageToken ? Number(pageToken) : 0;
      const end = start + pageSize;
      return { items: ids.slice(start, end), nextPageToken: end < ids.length ? String(end) : undefined, estimatedTotal: ids.length };
    },
    getThread: async (_ctx, id) => threads[id]!,
  } as Partial<MailProvider> as MailProvider;
}

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { p50: at(0.5), p95: at(0.95), max: sorted.at(-1)! };
}

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  const value = await fn();
  return [value, performance.now() - start];
}

/** Progress and the report go to stdout; the app logs nothing here. */
const say = (line: string) => void process.stdout.write(`${line}\n`);
const ms = (n: number) => `${Math.round(n)} ms`;
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function main() {
  const key = () => `1:${randomBytes(32).toString("base64")}`;
  const config = loadConfig({
    NODE_ENV: "test",
    WEB_ORIGIN: "http://localhost:3000",
    API_ORIGIN: "http://localhost:4000",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    SESSION_SECRET: randomBytes(32).toString("base64"),
    TOKEN_ENCRYPTION_KEYS: key(),
    TOKEN_ENCRYPTION_ACTIVE_VERSION: "1",
    CONTENT_ENCRYPTION_KEYS: key(),
    CONTENT_ENCRYPTION_ACTIVE_VERSION: "1",
    AUDIT_HMAC_KEY: randomBytes(32).toString("base64"),
    GOOGLE_LOGIN_CLIENT_ID: "load-test",
    GOOGLE_LOGIN_CLIENT_SECRET: "load-test",
    MS_CLIENT_ID: "load-test",
    MS_CLIENT_SECRET: "load-test",
  });

  say(`Generating ${EMAILS} emails...`);
  const threads = generateMailbox();
  const threadCount = Object.keys(threads).length;
  const provider = fakeProvider(threads);

  await resetTestDatabase(databaseUrl!);
  const { db, close } = createDb(databaseUrl!, { max: 10 });
  const redis = new Redis(redisUrl);
  await redis.flushdb();

  const [user] = await db.insert(schema.users).values({ email: ME, emailVerified: true }).returning();
  const userId = user!.id;
  const mailboxId = uuidv7();
  await db.insert(schema.mailboxes).values({
    id: mailboxId,
    userId,
    provider: "gmail",
    providerAccountId: "load-test",
    email: ME,
    displayName: "Alex",
    color: "blue",
    syncState: "syncing",
    ...tokenColumns(config.tokenKeys, mailboxId, { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + DAY), scopes: [] }),
  });

  // First sync, page by page as the worker runs it.
  say(`Syncing ${threadCount} threads...`);
  const deps = { db, redis, providers: { gmail: provider }, tokenKeys: config.tokenKeys, contentKeys: config.contentKeys };
  const pageTimes: number[] = [];
  let job: SyncJob = { mailboxId, kind: "initial", since: new Date(NOW.getTime() - 90 * DAY).toISOString(), processed: 0 };
  const lock = uuidv7();
  const syncStart = performance.now();
  for (;;) {
    const [result, took] = await timed(() => runSyncJob(deps, job, lock));
    pageTimes.push(took);
    if (result.outcome !== "next") {
      if (result.outcome !== "done") throw new Error(`Sync stopped: ${result.outcome}`);
      break;
    }
    job = result.next;
    if (pageTimes.length % 50 === 0) say(`  ${job.processed} of ${threadCount}`);
  }
  const syncTotal = performance.now() - syncStart;

  // The inbox through the real routes, with a session like the browser's.
  const app = await buildApp({ config, db, redis, mailProviders: { gmail: provider } }, { logger: false });
  const session = await createSession(db, config.sessionSecrets, userId);
  const get = async (url: string) => {
    const res = await app.inject({ method: "GET", url, headers: { cookie: `cb_session=${session.cookieValue}` } });
    if (res.statusCode !== 200) throw new Error(`${url} returned ${res.statusCode}`);
    return res.json() as { nextCursor?: string | null };
  };
  const RUNS = 30;
  const routes: [string, () => Promise<unknown>][] = [
    ["Inbox, first page (50)", () => get("/v1/threads?limit=50")],
    ["Inbox, unread only", () => get("/v1/threads?limit=50&unread=true")],
    ["Inbox, one sender", () => get(`/v1/threads?limit=50&from=${encodeURIComponent(people[7]!.email)}`)],
    ["Folder counts", () => get("/v1/threads/counts")],
  ];
  const latencies: { name: string; p50: number; p95: number; max: number }[] = [];
  for (const [name, fn] of routes) {
    await fn(); // warm up
    const samples: number[] = [];
    for (let i = 0; i < RUNS; i++) samples.push((await timed(fn))[1]);
    latencies.push({ name, ...stats(samples) });
  }
  // Deep paging: the tenth page, following cursors.
  const deep: number[] = [];
  for (let r = 0; r < 5; r++) {
    let cursor: string | null | undefined;
    for (let page = 0; page < 10; page++) {
      const url = `/v1/threads?limit=50${cursor ? `&cursor=${cursor}` : ""}`;
      const [res, took] = await timed(() => get(url));
      if (page === 9) deep.push(took);
      cursor = res.nextCursor;
    }
  }
  latencies.push({ name: "Inbox, tenth page", ...stats(deep) });
  await app.close();

  // Export everything, as the worker does, then download it once.
  const exportJob = { userId, exportId: uuidv7() };
  await startExport(redis, exportJob);
  const heapBefore = process.memoryUsage().heapUsed;
  const [, exportBuild] = await timed(() => runExportJob({ db, redis, contentKeys: config.contentKeys }, exportJob));
  const heapAfter = process.memoryUsage().heapUsed;
  const stored = (await redis.strlen(`cb:export:${userId}:${exportJob.exportId}`)) ?? 0;
  const [file, exportTake] = await timed(() => takeExport({ redis, contentKeys: config.contentKeys }, userId, exportJob.exportId));

  // Sizes, after the sync.
  const [counts] = (await db.execute(sql`
    SELECT (SELECT count(*)::int FROM threads) AS threads, (SELECT count(*)::int FROM messages) AS messages`)) as unknown as { threads: number; messages: number }[];
  const tables = (await db.execute(sql`
    SELECT relname AS name, pg_total_relation_size(relid)::bigint AS bytes
    FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 6`)) as unknown as { name: string; bytes: string }[];
  const [database] = (await db.execute(sql`SELECT pg_database_size(current_database())::bigint AS bytes`)) as unknown as { bytes: string }[];

  const lines = [
    `Load test: ${counts!.messages} emails in ${counts!.threads} threads, one mailbox (${new Date().toISOString().slice(0, 10)})`,
    "",
    "| Step | Result |",
    "| --- | --- |",
    `| First sync, total | ${(syncTotal / 1000).toFixed(1)} s (${Math.round(counts!.messages / (syncTotal / 1000))} emails/s) |`,
    `| First sync, one page of 50 threads | p50 ${ms(stats(pageTimes).p50)}, p95 ${ms(stats(pageTimes).p95)}, max ${ms(stats(pageTimes).max)} |`,
    ...latencies.map((l) => `| ${l.name} | p50 ${ms(l.p50)}, p95 ${ms(l.p95)}, max ${ms(l.max)} |`),
    `| Export, build | ${ms(exportBuild)} (heap +${mb(Math.max(0, heapAfter - heapBefore))}) |`,
    `| Export, stored in Redis (gzip, encrypted) | ${mb(stored)} |`,
    `| Export, download | ${ms(exportTake)}, ${mb(Buffer.byteLength(file ?? ""))} of JSON |`,
    `| Database size | ${mb(Number(database!.bytes))} |`,
    ...tables.map((t) => `| Table ${t.name} | ${mb(Number(t.bytes))} |`),
  ];
  say(`\n${lines.join("\n")}`);

  await redis.flushdb();
  await Promise.allSettled([close(), redis.quit()]);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
