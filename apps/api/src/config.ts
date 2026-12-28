import { parseKeyRing, type KeyRing } from "@clearbox/shared/crypto";
import { z } from "zod";

const optional = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.url(),
  API_ORIGIN: z.url(),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  TOKEN_ENCRYPTION_KEYS: z.string().min(1),
  TOKEN_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive(),
  CONTENT_ENCRYPTION_KEYS: z.string().min(1),
  CONTENT_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive(),
  AUDIT_HMAC_KEY: z.string().min(32, "AUDIT_HMAC_KEY must be at least 32 characters"),

  // Sign-in providers are optional, so local development can run with just one.
  GOOGLE_LOGIN_CLIENT_ID: optional,
  GOOGLE_LOGIN_CLIENT_SECRET: optional,
  MS_CLIENT_ID: optional,
  MS_CLIENT_SECRET: optional,
  MS_TENANT: z.string().default("common"),
});

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface Config {
  env: "development" | "test" | "production";
  port: number;
  webOrigin: string;
  apiOrigin: string;
  databaseUrl: string;
  redisUrl: string;
  logLevel: string;
  sessionSecret: string;
  auditHmacKey: string;
  tokenKeys: KeyRing;
  contentKeys: KeyRing;
  /** Cookies get the __Host- prefix and Secure flag unless the API runs on plain http (local only). */
  secureCookies: boolean;
  google?: OAuthClient;
  microsoft?: OAuthClient & { tenant: string };
}

/**
 * Reads and validates the environment. Error messages name the variable but
 * never echo its value, since most of them are secrets.
 */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment:\n${problems}`);
  }
  const e = parsed.data;
  const secureCookies = new URL(e.API_ORIGIN).protocol === "https:";
  if (e.NODE_ENV === "production" && !secureCookies) {
    throw new Error("Invalid environment:\n  API_ORIGIN: must use https in production");
  }
  const pair = (id?: string, secret?: string) => (id && secret ? { clientId: id, clientSecret: secret } : undefined);
  const ms = pair(e.MS_CLIENT_ID, e.MS_CLIENT_SECRET);

  return {
    env: e.NODE_ENV,
    port: e.API_PORT,
    webOrigin: new URL(e.WEB_ORIGIN).origin,
    apiOrigin: new URL(e.API_ORIGIN).origin,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    logLevel: e.LOG_LEVEL,
    sessionSecret: e.SESSION_SECRET,
    auditHmacKey: e.AUDIT_HMAC_KEY,
    tokenKeys: parseKeyRing(e.TOKEN_ENCRYPTION_KEYS, e.TOKEN_ENCRYPTION_ACTIVE_VERSION, "TOKEN_ENCRYPTION_KEYS"),
    contentKeys: parseKeyRing(
      e.CONTENT_ENCRYPTION_KEYS,
      e.CONTENT_ENCRYPTION_ACTIVE_VERSION,
      "CONTENT_ENCRYPTION_KEYS",
    ),
    secureCookies,
    google: pair(e.GOOGLE_LOGIN_CLIENT_ID, e.GOOGLE_LOGIN_CLIENT_SECRET),
    microsoft: ms && { ...ms, tenant: e.MS_TENANT },
  };
}
