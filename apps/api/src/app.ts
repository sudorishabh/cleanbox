import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import type { Database } from "@clearbox/db";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import type { Config } from "./config";
import { loggerOptions } from "./logger";
import { errorHandler } from "./plugins/errors";
import { metrics } from "./plugins/metrics";
import { session } from "./plugins/session";
import { healthRoutes } from "./routes/health";
import { meRoutes } from "./routes/me";
import { authRoutes } from "./routes/auth";
import { createOidcProviders, type OidcDeps } from "./auth/oidc";
import {
  createActionQueue,
  createExportQueue,
  createSendQueue,
  createSyncQueue,
  type ActionQueue,
  type ExportQueue,
  type SendQueue,
  type SyncQueue,
} from "@clearbox/mail";
import { createMailProviders, type MailProviders } from "./mail/providers";
import { mailboxRoutes } from "./routes/mailboxes";
import { threadRoutes } from "./routes/threads";
import { messageRoutes } from "./routes/messages";
import { followUpRoutes } from "./routes/follow-ups";
import { meetingRoutes } from "./routes/meetings";
import { accountRoutes } from "./routes/account";
import { notificationRoutes } from "./routes/notifications";
import { eventRoutes } from "./routes/events";
import { webhookRoutes } from "./routes/webhooks";
import type { JWTVerifyGetKey } from "jose";
import { createOpenAiProvider, type LlmProvider } from "@clearbox/ai";
import { assistRoutes } from "./routes/assist";

export interface AppDeps {
  config: Config;
  db: Database;
  redis: Redis;
  /** Test hook: local signing keys and a fake fetch for the sign-in providers. */
  oidc?: OidcDeps;
  /** Test hooks: fake mailbox providers, and queues that record jobs instead of using BullMQ. */
  mailProviders?: MailProviders;
  syncQueue?: SyncQueue;
  actionQueue?: ActionQueue;
  sendQueue?: SendQueue;
  exportQueue?: ExportQueue;
  /** Test hook: local keys in place of Google's, for signed Pub/Sub pushes. */
  pushJwks?: JWTVerifyGetKey;
  /** Test hook: a fake model. Otherwise OpenAI when OPENAI_API_KEY is set, else AI is off (null). */
  llm?: LlmProvider | null;
}

declare module "fastify" {
  interface FastifyInstance {
    deps: AppDeps;
  }
}

const hopsTrusted = (hops: number) => (_address: string, hop: number) => hop < hops;

export async function buildApp(deps: AppDeps, options: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const { config } = deps;
  const serverOptions: FastifyServerOptions = {
    logger: options.logger === false ? false : loggerOptions(config.logLevel, config.env === "development"),
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    // A hop count trusts that many proxies nearest the server, as proxy-addr does for a number.
    trustProxy: typeof config.trustProxy === "number" ? hopsTrusted(config.trustProxy) : config.trustProxy,
    bodyLimit: 256 * 1024,
  };
  const app = Fastify(serverOptions);

  app.decorate("deps", deps);
  app.setErrorHandler(errorHandler);

  await app.register(helmet, {
    // The API returns JSON and redirects only, so nothing may be framed or loaded from it.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts: config.hsts ? { maxAge: 31536000, includeSubDomains: true } : false,
  });
  await app.register(cors, {
    origin: config.webOrigin,
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE"],
    allowedHeaders: ["content-type", "x-csrf-token"],
  });
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
    redis: deps.redis,
    nameSpace: "rl:",
  });
  await app.register(cookie);
  await app.register(metrics);

  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });

  await app.register(session);

  const syncQueue = deps.syncQueue ?? createSyncQueue(deps.redis);
  const actionQueue = deps.actionQueue ?? createActionQueue(deps.redis);
  const sendQueue = deps.sendQueue ?? createSendQueue(deps.redis);
  const exportQueue = deps.exportQueue ?? createExportQueue(deps.redis);
  app.addHook("onClose", async () => {
    await Promise.all([syncQueue.close(), actionQueue.close(), sendQueue.close(), exportQueue.close()]);
  });

  await app.register(healthRoutes);
  await app.register(
    async (v1) => {
      await v1.register(authRoutes, { providers: createOidcProviders(config, deps.oidc) });
      const mailProviders = deps.mailProviders ?? createMailProviders(config);
      await v1.register(mailboxRoutes, { providers: mailProviders, syncQueue });
      await v1.register(threadRoutes, { providers: mailProviders, actionQueue });
      const llm =
        deps.llm !== undefined
          ? deps.llm
          : config.ai.enabled
            ? createOpenAiProvider({ apiKey: config.ai.apiKey!, project: config.ai.project })
            : null;
      await v1.register(assistRoutes, { providers: mailProviders, llm });
      await v1.register(meRoutes, { aiEnabled: llm !== null });
      await v1.register(messageRoutes, { providers: mailProviders, sendQueue });
      await v1.register(notificationRoutes);
      await v1.register(followUpRoutes);
      await v1.register(meetingRoutes, { providers: mailProviders });
      await v1.register(accountRoutes, { providers: mailProviders, exportQueue });
      await v1.register(eventRoutes);
      await v1.register(webhookRoutes, { syncQueue, providers: mailProviders, jwks: deps.pushJwks });
    },
    { prefix: "/v1" },
  );
  return app;
}
