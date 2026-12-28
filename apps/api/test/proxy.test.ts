import { afterEach, describe, expect, it } from "vitest";
import { createTestApp, hasServices } from "./helpers";

describe.skipIf(!hasServices)("trust proxy (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>> | undefined;
  afterEach(() => t?.close());

  async function clientIp(trustProxy: string, forwardedFor: string) {
    t = await createTestApp({ TRUST_PROXY: trustProxy });
    t.app.get("/test/ip", async (request) => ({ ip: request.ip }));
    const res = await t.app.inject({
      method: "GET",
      url: "/test/ip",
      remoteAddress: "10.0.0.5",
      headers: { "x-forwarded-for": forwardedFor },
    });
    return res.json().ip as string;
  }

  it("ignores X-Forwarded-For unless a proxy is trusted", async () => {
    expect(await clientIp("false", "203.0.113.9")).toBe("10.0.0.5");
  });

  it("believes only as many hops as configured, so a client can't prepend a fake address", async () => {
    expect(await clientIp("1", "198.51.100.1, 203.0.113.9")).toBe("203.0.113.9");
  });

  it("believes listed proxy addresses", async () => {
    expect(await clientIp("10.0.0.0/8", "203.0.113.9")).toBe("203.0.113.9");
  });
});
