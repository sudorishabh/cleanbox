import { createDb } from "@clearbox/db";
import { Redis } from "ioredis";
import { buildApp } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const { db, close } = createDb(config.databaseUrl);
const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
const app = await buildApp({ config, db, redis });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await Promise.allSettled([close(), redis.quit()]);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

// Containers need every interface; a developer machine should not expose the API to its network.
await app.listen({ port: config.port, host: config.env === "production" ? "0.0.0.0" : "127.0.0.1" });
