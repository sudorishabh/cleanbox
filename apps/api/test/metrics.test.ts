import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, hasServices } from "./helpers";

const TOKEN = "m".repeat(40);

describe.skipIf(!hasServices)("metrics (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    t = await createTestApp({ METRICS_TOKEN: TOKEN });
  });
  afterAll(() => t?.close());

  const scrape = (token?: string) =>
    t.app.inject({ method: "GET", url: "/metrics", headers: token ? { authorization: `Bearer ${token}` } : {} });

  it("needs the token", async () => {
    expect((await scrape()).statusCode).toBe(401);
    expect((await scrape("wrong")).statusCode).toBe(401);
    expect((await scrape(TOKEN)).statusCode).toBe(200);
  });

  it("counts requests by route pattern, never by raw URL or id", async () => {
    const id = uuidv7();
    await t.app.inject({ method: "GET", url: `/v1/threads/${id}?q=secret+search` });
    await t.app.inject({ method: "GET", url: "/health" });
    const body = (await scrape(TOKEN)).body;
    expect(body).toMatch(/clearbox_api_http_requests_total\{route="\/v1\/threads\/:id",method="GET",status="4xx"\} 1/);
    expect(body).toMatch(/clearbox_api_http_requests_total\{route="\/health",method="GET",status="2xx"\} 1/);
    expect(body).toContain("clearbox_api_http_request_duration_seconds_bucket");
    expect(body).toContain("clearbox_api_process_resident_memory_bytes");
    expect(body).not.toContain(id);
    expect(body).not.toContain("secret");
  });
});

describe.skipIf(!hasServices)("metrics without a token (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());

  it("isn't served", async () => {
    expect((await t.app.inject({ method: "GET", url: "/metrics", headers: { authorization: `Bearer ${TOKEN}` } })).statusCode).toBe(404);
  });
});
