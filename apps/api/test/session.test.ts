import { schema } from "@clearbox/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSession, resolveSession, ABSOLUTE_MS } from "../src/auth/sessions";
import { createTestApp, hasServices } from "./helpers";

const ORIGIN = "http://localhost:3000";

describe.skipIf(!hasServices)("sessions and CSRF (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let userId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.db.delete(schema.users);
    const [user] = await t.db.insert(schema.users).values({ email: "alex@example.com", name: "Alex" }).returning();
    userId = user!.id;
  });

  async function signIn() {
    const s = await createSession(t.db, t.config.sessionSecret, userId);
    return { cookie: `cb_session=${s.cookieValue}`, csrf: s.csrfToken, raw: s.cookieValue };
  }

  it("returns 401 from /v1/me without a session", async () => {
    const res = await t.app.inject({ method: "GET", url: "/v1/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });

  it("returns the user and CSRF token for a valid session", async () => {
    const { cookie, csrf } = await signIn();
    const res = await t.app.inject({ method: "GET", url: "/v1/me", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ user: { email: "alex@example.com", name: "Alex" }, csrfToken: csrf });
  });

  it("stores only a keyed hash of the cookie value", async () => {
    const { raw } = await signIn();
    const rows = await t.db.select().from(schema.sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.idHash.toString("base64url")).not.toBe(raw);
    expect(rows[0]!.idHash.includes(Buffer.from(raw))).toBe(false);
  });

  it("rejects a tampered or unknown cookie and clears it", async () => {
    const res = await t.app.inject({ method: "GET", url: "/v1/me", headers: { cookie: "cb_session=" + "x".repeat(43) } });
    expect(res.statusCode).toBe(401);
    expect(res.headers["set-cookie"]).toContain("cb_session=;");
  });

  it("blocks a mutation from another origin", async () => {
    const { cookie, csrf } = await signIn();
    const res = await t.app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie, "x-csrf-token": csrf, origin: "https://evil.example" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("bad_origin");
  });

  it("blocks a mutation with no origin or referer", async () => {
    const { cookie, csrf } = await signIn();
    const res = await t.app.inject({ method: "POST", url: "/v1/auth/logout", headers: { cookie, "x-csrf-token": csrf } });
    expect(res.statusCode).toBe(403);
  });

  it("blocks a mutation with a missing or wrong CSRF token", async () => {
    const { cookie } = await signIn();
    for (const token of [undefined, "wrong"]) {
      const res = await t.app.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: { cookie, origin: ORIGIN, ...(token ? { "x-csrf-token": token } : {}) },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("bad_csrf");
    }
  });

  it("logs out: deletes the session and clears the cookie", async () => {
    const { cookie, csrf } = await signIn();
    const res = await t.app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie, "x-csrf-token": csrf, origin: ORIGIN },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers["set-cookie"]).toContain("cb_session=;");
    expect(await t.db.select().from(schema.sessions)).toHaveLength(0);
    const after = await t.app.inject({ method: "GET", url: "/v1/me", headers: { cookie } });
    expect(after.statusCode).toBe(401);
  });

  it("slides expiry forward on use but never past 90 days from sign-in", async () => {
    const start = new Date("2026-01-01T00:00:00Z");
    const s = await createSession(t.db, t.config.sessionSecret, userId, start);

    const day29 = new Date(start.getTime() + 29 * 86400000);
    const slid = await resolveSession(t.db, t.config.sessionSecret, s.cookieValue, day29);
    expect(slid?.renewed).toBe(true);
    expect(slid!.expiresAt.getTime()).toBe(day29.getTime() + 30 * 86400000);

    // Keep using it every 29 days: the cap holds at 90 days.
    let now = day29;
    for (let i = 0; i < 3; i++) {
      now = new Date(now.getTime() + 29 * 86400000);
      await resolveSession(t.db, t.config.sessionSecret, s.cookieValue, now);
    }
    const [row] = await t.db.select().from(schema.sessions).where(eq(schema.sessions.userId, userId));
    expect(row!.expiresAt.getTime()).toBe(start.getTime() + ABSOLUTE_MS);
    const past = new Date(start.getTime() + ABSOLUTE_MS + 1000);
    expect(await resolveSession(t.db, t.config.sessionSecret, s.cookieValue, past)).toBeNull();
  });
});
