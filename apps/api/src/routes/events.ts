import { eventStreamKey } from "@clearbox/mail";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { HttpError } from "../plugins/errors";
import { requireSession } from "../plugins/session";

/** A comment line every 25 seconds keeps proxies from closing a quiet stream. */
const HEARTBEAT_MS = 25_000;
/** Each open stream holds a Redis connection, so one user gets a few (tabs), not unlimited. */
const MAX_STREAMS_PER_USER = 5;
const STREAM_ID = /^\d{1,20}-\d{1,10}$/;

export interface EventStreamOptions {
  redis: Redis;
  userId: string;
  /** Sends events after this stream id: the browser's Last-Event-ID, or the latest when it opened. */
  from: string;
  write(chunk: string): void;
  isOpen(): boolean;
  heartbeatMs?: number;
}

/**
 * Forwards a user's events (ids only, no content) as Server-Sent Events until the client
 * goes away. The connection given is used only for this stream, since XREAD BLOCK holds it.
 */
export async function pipeEvents(o: EventStreamOptions) {
  const key = eventStreamKey(o.userId);
  let last = o.from;
  while (o.isOpen()) {
    const result = await o.redis.xread("COUNT", 100, "BLOCK", o.heartbeatMs ?? HEARTBEAT_MS, "STREAMS", key, last);
    if (!o.isOpen()) return;
    if (!result) {
      o.write(": ping\n\n");
      continue;
    }
    for (const [id, fields] of result[0]![1]) {
      last = id;
      const json = fields[fields.indexOf("event") + 1];
      if (!json) continue;
      const { type } = JSON.parse(json) as { type: string };
      o.write(`id: ${id}\nevent: ${type}\ndata: ${json}\n\n`);
    }
  }
}

/** The newest event id now, so a stream starts there without missing one sent while it opens. */
async function latestId(redis: Redis, userId: string) {
  const [newest] = await redis.xrevrange(eventStreamKey(userId), "+", "-", "COUNT", 1);
  return newest?.[0] ?? "0-0";
}

export async function eventRoutes(app: FastifyInstance) {
  const { redis } = app.deps;
  const open = new Map<string, number>();
  const closers = new Set<() => void>();
  // Open streams never go idle, so shutting down ends them rather than waiting.
  app.addHook("preClose", async () => {
    for (const close of closers) close();
  });

  app.get("/events", { preHandler: requireSession }, async (request, reply) => {
    const userId = request.session!.userId;
    if ((open.get(userId) ?? 0) >= MAX_STREAMS_PER_USER) {
      throw new HttpError(429, "too_many_streams", "Too many open tabs are following updates. Close some and reload.");
    }
    const header = request.headers["last-event-id"];
    const from = typeof header === "string" && STREAM_ID.test(header) ? header : await latestId(redis, userId);

    open.set(userId, (open.get(userId) ?? 0) + 1);
    const connection = redis.duplicate();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      const left = (open.get(userId) ?? 1) - 1;
      if (left > 0) open.set(userId, left);
      else open.delete(userId);
      closers.delete(close);
      // Ends the blocking read at once.
      connection.disconnect();
      reply.raw.end();
    };
    closers.add(close);
    // The response closes when the browser goes away (the request closes once it has been read).
    reply.raw.on("close", close);

    // Headers set so far (CORS, security) go out with the stream's own.
    reply.hijack();
    const set = Object.entries(reply.getHeaders()).filter((e): e is [string, string | number | string[]] => e[1] !== undefined);
    reply.raw.writeHead(200, {
      ...Object.fromEntries(set),
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    // Tells EventSource how long to wait before reconnecting.
    reply.raw.write("retry: 3000\n\n");

    try {
      await pipeEvents({ redis: connection, userId, from, write: (c) => reply.raw.write(c), isOpen: () => !closed });
    } catch (error) {
      if (!closed) request.log.warn({ type: (error as Error).name }, "event stream failed");
    } finally {
      close();
    }
  });
}
