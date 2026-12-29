import { safeEqual, sha256 } from "@clearbox/shared/crypto";
import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { collectDefaultMetrics, Counter, Histogram, Registry } from "prom-client";

/**
 * Request rates, latency and errors for any Prometheus-compatible reader, plus process
 * metrics (memory, CPU, event loop lag). Labels are the route pattern, method and status
 * class: never a raw URL, an id or anything a user wrote. The page needs METRICS_TOKEN.
 */
export const metrics = fp(async (app: FastifyInstance) => {
  const token = app.deps.config.metricsToken;
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: "clearbox_api_" });
  const requests = new Counter({
    name: "clearbox_api_http_requests_total",
    help: "HTTP requests by route pattern, method and status class",
    labelNames: ["route", "method", "status"] as const,
    registers: [registry],
  });
  const duration = new Histogram({
    name: "clearbox_api_http_request_duration_seconds",
    help: "HTTP request duration by route pattern and method",
    labelNames: ["route", "method"] as const,
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  app.addHook("onResponse", async (request, reply) => {
    const route = request.routeOptions.url ?? "unmatched";
    if (route === "/metrics") return;
    const status = `${Math.floor(reply.statusCode / 100)}xx`;
    requests.inc({ route, method: request.method, status });
    duration.observe({ route, method: request.method }, reply.elapsedTime / 1000);
  });

  app.get("/metrics", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request, reply) => {
    if (!token) return reply.status(404).send({ error: { code: "not_found", message: "Not found", requestId: request.id } });
    const given = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? "";
    // Hashes are compared, so the check takes the same time whatever the length.
    if (!safeEqual(sha256(given), sha256(token))) {
      return reply.status(401).send({ error: { code: "unauthenticated", message: "A metrics token is required.", requestId: request.id } });
    }
    return reply.header("content-type", registry.contentType).header("cache-control", "no-store").send(await registry.metrics());
  });
});
