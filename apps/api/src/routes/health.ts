import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

export async function healthRoutes(app: FastifyInstance) {
  // Liveness: the process is up.
  app.get("/health", { config: { rateLimit: false } }, async () => ({ ok: true }));

  // Readiness: Postgres and Redis both answer.
  app.get("/health/ready", { config: { rateLimit: false } }, async (_request, reply) => {
    const { db, redis } = app.deps;
    const [database, cache] = await Promise.all([
      db.execute(sql`select 1`).then(() => true, () => false),
      redis.ping().then((r) => r === "PONG", () => false),
    ]);
    const ok = database && cache;
    return reply.status(ok ? 200 : 503).send({ ok, database, redis: cache });
  });
}
