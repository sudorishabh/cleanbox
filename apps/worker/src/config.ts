import { loadAiConfig, type AiConfig } from "@clearbox/ai";
import { parseKeyRing, type KeyRing } from "@clearbox/shared/crypto";
import { z } from "zod";

const optional = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  TOKEN_ENCRYPTION_KEYS: z.string().min(1),
  TOKEN_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive(),
  CONTENT_ENCRYPTION_KEYS: z.string().min(1),
  CONTENT_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive(),
  GOOGLE_MAIL_CLIENT_ID: optional,
  GOOGLE_MAIL_CLIENT_SECRET: optional,
  /** Off until set: Gmail push through Pub/Sub. The one-minute poll runs either way. */
  GOOGLE_PUBSUB_TOPIC: optional,
  INITIAL_SYNC_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  SEND_LATER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  BODY_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
});

export interface WorkerConfig {
  env: "development" | "test" | "production";
  databaseUrl: string;
  redisUrl: string;
  logLevel: string;
  tokenKeys: KeyRing;
  contentKeys: KeyRing;
  googleMail?: { clientId: string; clientSecret: string };
  pubsubTopic?: string;
  initialSyncDays: number;
  sendLaterMaxAttempts: number;
  bodyCacheTtlSeconds: number;
  /** OpenAI settings; classification runs only when `ai.enabled`. */
  ai: AiConfig;
}

/** Names invalid variables without echoing their values. */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment:\n${problems}`);
  }
  const e = parsed.data;
  return {
    env: e.NODE_ENV,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    logLevel: e.LOG_LEVEL,
    tokenKeys: parseKeyRing(e.TOKEN_ENCRYPTION_KEYS, e.TOKEN_ENCRYPTION_ACTIVE_VERSION, "TOKEN_ENCRYPTION_KEYS"),
    contentKeys: parseKeyRing(e.CONTENT_ENCRYPTION_KEYS, e.CONTENT_ENCRYPTION_ACTIVE_VERSION, "CONTENT_ENCRYPTION_KEYS"),
    googleMail:
      e.GOOGLE_MAIL_CLIENT_ID && e.GOOGLE_MAIL_CLIENT_SECRET
        ? { clientId: e.GOOGLE_MAIL_CLIENT_ID, clientSecret: e.GOOGLE_MAIL_CLIENT_SECRET }
        : undefined,
    pubsubTopic: e.GOOGLE_PUBSUB_TOPIC,
    initialSyncDays: e.INITIAL_SYNC_DAYS,
    sendLaterMaxAttempts: e.SEND_LATER_MAX_ATTEMPTS,
    bodyCacheTtlSeconds: e.BODY_CACHE_TTL_SECONDS,
    ai: loadAiConfig(source),
  };
}
