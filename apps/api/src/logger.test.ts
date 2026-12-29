import Fastify from "fastify";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { loggerOptions } from "./logger";

describe("request logging", () => {
  it("logs the route pattern, never the query, headers or body", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const options = loggerOptions("info", false) as object;
    const app = Fastify({ logger: { ...options, stream } });
    app.post("/v1/things/:id", async () => ({ ok: true }));

    await app.inject({
      method: "POST",
      url: "/v1/things/42?code=oauth-code-value&q=quarterly+board+pack",
      headers: { cookie: "__Host-sid=session-value", authorization: "Bearer token-value" },
      payload: { subject: "Confidential acquisition" },
    });
    await app.close();

    const log = lines.join("\n");
    expect(log).toContain("/v1/things/:id");
    for (const secret of ["oauth-code-value", "quarterly", "session-value", "token-value", "Confidential"]) {
      expect(log).not.toContain(secret);
    }
  });

  it("redacts mail content and secrets logged by hand, at the top level and nested", () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const app = Fastify({ logger: { ...(loggerOptions("info", false) as object), stream } });
    app.log.info({ subject: "Confidential acquisition", mailbox: { email: "alex@example.com", accessToken: "token-value" }, count: 3 }, "by hand");
    const log = lines.join("\n");
    expect(log).toContain('"count":3');
    for (const secret of ["Confidential", "alex@example.com", "token-value"]) expect(log).not.toContain(secret);
  });
});
