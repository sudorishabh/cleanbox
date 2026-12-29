import { createDb } from "@clearbox/db";
import { resetTestDatabase } from "@clearbox/db/testing";
import { randomBytes } from "node:crypto";
import type { ActionJob, ExportJob, SendJob } from "@clearbox/mail";
import { Redis } from "ioredis";
import { buildApp, type AppDeps } from "../src/app";
import type { OidcDeps } from "../src/auth/oidc";
import { loadConfig } from "../src/config";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";
export const hasServices = Boolean(TEST_DATABASE_URL);

const key = () => `1:${randomBytes(32).toString("base64")}`;

export function testEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    WEB_ORIGIN: "http://localhost:3000",
    API_ORIGIN: "http://localhost:4000",
    DATABASE_URL: TEST_DATABASE_URL ?? "postgres://unused/unused_test",
    REDIS_URL: TEST_REDIS_URL,
    SESSION_SECRET: randomBytes(32).toString("base64"),
    TOKEN_ENCRYPTION_KEYS: key(),
    TOKEN_ENCRYPTION_ACTIVE_VERSION: "1",
    CONTENT_ENCRYPTION_KEYS: key(),
    CONTENT_ENCRYPTION_ACTIVE_VERSION: "1",
    AUDIT_HMAC_KEY: randomBytes(32).toString("base64"),
    GOOGLE_LOGIN_CLIENT_ID: "google-client",
    GOOGLE_LOGIN_CLIENT_SECRET: "google-secret",
    MS_CLIENT_ID: "ms-client",
    MS_CLIENT_SECRET: "ms-secret",
    ...overrides,
  };
}

/** Builds the app against the test database and a dedicated Redis db (15), both wiped first. */
export async function createTestApp(
  overrides: Record<string, string> = {},
  oidc?: OidcDeps,
  extra: Pick<AppDeps, "mailProviders" | "syncQueue" | "pushJwks" | "llm"> = {},
) {
  await resetTestDatabase(TEST_DATABASE_URL!);
  const config = loadConfig(testEnv(overrides));
  const { db, close } = createDb(config.databaseUrl, { max: 3 });
  const redis = new Redis(config.redisUrl);
  await redis.flushdb();
  // Recorded instead of queued, so tests can read what would reach the worker.
  const queued = { actions: [] as ActionJob[], sends: [] as { job: SendJob; sendAt: Date; attempts: number }[], exports: [] as ExportJob[] };
  const actionQueue = { enqueue: async (jobs: ActionJob[]) => void queued.actions.push(...jobs), close: async () => {} };
  const sendQueue = {
    schedule: async (job: SendJob, sendAt: Date, attempts: number) => void queued.sends.push({ job, sendAt, attempts }),
    close: async () => {},
  };
  const exportQueue = { enqueue: async (job: ExportJob) => void queued.exports.push(job), close: async () => {} };
  const app = await buildApp({ config, db, redis, oidc, actionQueue, sendQueue, exportQueue, ...extra }, { logger: false });
  return {
    app,
    config,
    db,
    redis,
    queued,
    async close() {
      await app.close();
      await Promise.allSettled([close(), redis.quit()]);
    },
  };
}
