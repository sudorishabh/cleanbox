import { loadAiConfig, type AiConfig } from "@clearbox/ai";
import type { PushSettings } from "@clearbox/mail";
import { parseKeyRing, type KeyRing } from "@clearbox/shared/crypto";
import { z } from "zod";
import type { SessionSecrets } from "./auth/sessions";

const optional = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));

const flag = z
  .enum(["true", "false", ""])
  .optional()
  .transform((v) => (v ? v === "true" : undefined));

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.url(),
  API_ORIGIN: z.url(),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Secure, __Host- cookies. Defaults to on in production, where turning it off is refused. */
  COOKIE_SECURE: flag,
  /** Which proxies may set X-Forwarded-*: "false", a hop count, or comma-separated addresses/CIDRs. */
  TRUST_PROXY: optional,

  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  /** The secret being rotated out. Its sessions keep working and move to SESSION_SECRET on use. */
  SESSION_SECRET_PREVIOUS: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined))
    .refine((v) => v === undefined || v.length >= 32, "SESSION_SECRET_PREVIOUS must be at least 32 characters"),
  TOKEN_ENCRYPTION_KEYS: z.string().min(1),
  TOKEN_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive(),
  CONTENT_ENCRYPTION_KEYS: z.string().min(1),
  CONTENT_ENCRYPTION_ACTIVE_VERSION: z.coerce.number().int().positive(),
  AUDIT_HMAC_KEY: z.string().min(32, "AUDIT_HMAC_KEY must be at least 32 characters"),
  /** Bearer token for GET /metrics. Without it the page isn't served. */
  METRICS_TOKEN: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined))
    .refine((v) => v === undefined || v.length >= 32, "METRICS_TOKEN must be at least 32 characters"),

  // Sign-in providers are optional, so local development can run with just one.
  GOOGLE_LOGIN_CLIENT_ID: optional,
  GOOGLE_LOGIN_CLIENT_SECRET: optional,
  MS_CLIENT_ID: optional,
  MS_CLIENT_SECRET: optional,
  MS_TENANT: z.string().default("common"),

  // The mailbox client (Gmail scopes) is separate from sign-in, so sign-in never asks for mail access.
  GOOGLE_MAIL_CLIENT_ID: optional,
  GOOGLE_MAIL_CLIENT_SECRET: optional,

  // Gmail push through Pub/Sub: off until all three are set. The worker polls every minute either way.
  GOOGLE_PUBSUB_TOPIC: optional,
  GOOGLE_PUBSUB_PUSH_AUDIENCE: optional,
  GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT: optional,

  // Outlook push: Graph posts change notifications here. Graph only calls public HTTPS
  // addresses, so this stays empty locally and the worker's poll keeps mail current.
  PUBLIC_WEBHOOK_BASE_URL: optional.refine((v) => v === undefined || /^https:\/\/[^/]+/.test(v), "PUBLIC_WEBHOOK_BASE_URL must be an https:// URL"),

  INITIAL_SYNC_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  SEND_LATER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  BODY_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
});

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface Config {
  env: "development" | "test" | "production";
  /** Bearer token for GET /metrics; unset turns the page off. */
  metricsToken?: string;
  port: number;
  webOrigin: string;
  apiOrigin: string;
  databaseUrl: string;
  redisUrl: string;
  logLevel: string;
  sessionSecrets: SessionSecrets;
  auditHmacKey: string;
  tokenKeys: KeyRing;
  contentKeys: KeyRing;
  cookies: {
    /** Set from COOKIE_SECURE, never from the request: a proxy can't downgrade it. */
    secure: boolean;
    session: string;
    oauthState: string;
  };
  /** Passed to Fastify; decides whose X-Forwarded-For is believed (rate limits use the client IP). */
  trustProxy: boolean | number | string[];
  /** Send HSTS: the API is served over https. */
  hsts: boolean;
  google?: OAuthClient;
  microsoft?: OAuthClient & { tenant: string };
  /** Gmail mailbox client; connecting Gmail is off without it. */
  googleMail?: OAuthClient;
  /** Outlook push (Graph subscriptions); needs the Microsoft client and a public HTTPS origin. */
  graphPush?: { webhookBaseUrl: string };
  /** Gmail push; the webhook and watches are off without it. */
  gmailPush?: { topic: string; audience: string; serviceAccount: string };
  initialSyncDays: number;
  sendLaterMaxAttempts: number;
  bodyCacheTtlSeconds: number;
  /** OpenAI settings; the on-demand AI features answer only when `ai.enabled`. */
  ai: AiConfig;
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
  const production = e.NODE_ENV === "production";
  const https = new URL(e.API_ORIGIN).protocol === "https:";
  const secure = e.COOKIE_SECURE ?? production;
  const trustProxy = parseTrustProxy(e.TRUST_PROXY);

  const problems: string[] = [];
  if (production) {
    if (!https) problems.push("API_ORIGIN: must use https in production");
    if (!secure) problems.push("COOKIE_SECURE: can't be turned off in production");
    if (e.TRUST_PROXY === undefined) {
      problems.push('TRUST_PROXY: required in production ("false", a hop count, or proxy addresses)');
    } else if (trustProxy === true) {
      problems.push("TRUST_PROXY: trusting every proxy lets clients fake their address; give a hop count or addresses");
    }
  }
  const push = [e.GOOGLE_PUBSUB_TOPIC, e.GOOGLE_PUBSUB_PUSH_AUDIENCE, e.GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT];
  if (push.some(Boolean) && !push.every(Boolean)) {
    problems.push("GOOGLE_PUBSUB_*: set the topic, push audience and push service account together, or none of them");
  }
  if (trustProxy === null) problems.push('TRUST_PROXY: use "true", "false", a hop count, or comma-separated addresses');
  if (problems.length > 0) throw new Error(`Invalid environment:\n${problems.map((p) => `  ${p}`).join("\n")}`);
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
    sessionSecrets: { current: e.SESSION_SECRET, previous: e.SESSION_SECRET_PREVIOUS },
    auditHmacKey: e.AUDIT_HMAC_KEY,
    metricsToken: e.METRICS_TOKEN,
    tokenKeys: parseKeyRing(e.TOKEN_ENCRYPTION_KEYS, e.TOKEN_ENCRYPTION_ACTIVE_VERSION, "TOKEN_ENCRYPTION_KEYS"),
    contentKeys: parseKeyRing(
      e.CONTENT_ENCRYPTION_KEYS,
      e.CONTENT_ENCRYPTION_ACTIVE_VERSION,
      "CONTENT_ENCRYPTION_KEYS",
    ),
    cookies: secure
      ? { secure, session: "__Host-cb_session", oauthState: "__Secure-cb_oauth_state" }
      : { secure, session: "cb_session", oauthState: "cb_oauth_state" },
    trustProxy: trustProxy ?? false,
    hsts: https,
    google: pair(e.GOOGLE_LOGIN_CLIENT_ID, e.GOOGLE_LOGIN_CLIENT_SECRET),
    microsoft: ms && { ...ms, tenant: e.MS_TENANT },
    googleMail: pair(e.GOOGLE_MAIL_CLIENT_ID, e.GOOGLE_MAIL_CLIENT_SECRET),
    gmailPush:
      e.GOOGLE_PUBSUB_TOPIC && e.GOOGLE_PUBSUB_PUSH_AUDIENCE && e.GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT
        ? { topic: e.GOOGLE_PUBSUB_TOPIC, audience: e.GOOGLE_PUBSUB_PUSH_AUDIENCE, serviceAccount: e.GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT }
        : undefined,
    graphPush: ms && e.PUBLIC_WEBHOOK_BASE_URL ? { webhookBaseUrl: e.PUBLIC_WEBHOOK_BASE_URL } : undefined,
    initialSyncDays: e.INITIAL_SYNC_DAYS,
    sendLaterMaxAttempts: e.SEND_LATER_MAX_ATTEMPTS,
    bodyCacheTtlSeconds: e.BODY_CACHE_TTL_SECONDS,
    ai: loadAiConfig(source),
  };
}

/** "true"/"false", a hop count, or a list of addresses and CIDRs; null when it's none of those. */
function parseTrustProxy(value: string | undefined): boolean | number | string[] | null {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  if (/^\d+$/.test(value)) return Number(value);
  const list = value.split(",").map((v) => v.trim()).filter(Boolean);
  return list.length > 0 && list.every((v) => /^[\d.:a-fA-F]+(\/\d{1,3})?$/.test(v)) ? list : null;
}

/** Push settings for the mail package: which providers notify Clearbox, and where. */
export function pushSettings(config: Pick<Config, "gmailPush" | "graphPush">): PushSettings {
  return { gmailTopic: config.gmailPush?.topic, webhookBaseUrl: config.graphPush?.webhookBaseUrl };
}
