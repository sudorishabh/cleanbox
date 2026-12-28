import { schema } from "@clearbox/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { OidcIdentity } from "../src/auth/oidc";
import { AccountConflictError, findOrCreateUser } from "../src/auth/users";
import { safeRedirectPath } from "../src/routes/auth";
import { createTestApp, hasServices } from "./helpers";

describe("safeRedirectPath", () => {
  it("allows app paths and rejects anything that leaves the app", () => {
    expect(safeRedirectPath("/inbox?view=today")).toBe("/inbox?view=today");
    for (const bad of [undefined, "", "inbox", "//evil.com", "/\\evil.com", "https://evil.com"]) {
      expect(safeRedirectPath(bad)).toBe("/");
    }
  });
});

const TID = "11111111-2222-3333-4444-555555555555";

describe.skipIf(!hasServices)("sign-in with Google and Microsoft (integration)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let sign: (claims: JWTPayload) => Promise<string>;
  /** What the fake token endpoint returns next. */
  let nextIdToken: () => Promise<string>;
  let tokenRequests: URLSearchParams[] = [];

  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" };
    const jwks = createLocalJWKSet({ keys: [jwk] });
    sign = (claims) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      tokenRequests.push(new URLSearchParams(String(init?.body)));
      return new Response(JSON.stringify({ id_token: await nextIdToken(), access_token: "unused" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    t = await createTestApp({}, { fetch: fakeFetch, jwks: { google: jwks, microsoft: jwks } });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    tokenRequests = [];
    // Each test starts under the sign-in rate limit, which lives in Redis.
    await t.redis.flushdb();
    await t.db.delete(schema.users);
    await t.db.delete(schema.auditLog);
  });

  /** Runs /start, then /callback with an ID token built from the claims and the stored nonce. */
  async function signInWith(method: "google" | "microsoft", claims: (nonce: string) => JWTPayload, redirect = "/inbox") {
    const start = await t.app.inject({ method: "GET", url: `/v1/auth/${method}/start?redirect=${encodeURIComponent(redirect)}` });
    const authorize = new URL(start.headers.location as string);
    const state = authorize.searchParams.get("state")!;
    const nonce = authorize.searchParams.get("nonce")!;
    const stateCookie = start.cookies.find((c) => c.name === "cb_oauth_state")!;
    nextIdToken = () => sign(claims(nonce));
    const callback = await t.app.inject({
      method: "GET",
      url: `/v1/auth/${method}/callback?code=auth-code&state=${state}`,
      cookies: { cb_oauth_state: stateCookie.value },
    });
    return { start, authorize, state, stateCookie, callback };
  }

  const google = (over: JWTPayload = {}) => (nonce: string): JWTPayload => ({
    iss: "https://accounts.google.com",
    aud: "google-client",
    sub: "google-sub-1",
    email: "Alex@Example.com",
    email_verified: true,
    name: "Alex Morgan",
    nonce,
    ...over,
  });
  const microsoft = (over: JWTPayload = {}) => (nonce: string): JWTPayload => ({
    iss: `https://login.microsoftonline.com/${TID}/v2.0`,
    aud: "ms-client",
    tid: TID,
    oid: "ms-oid-1",
    preferred_username: "alex@example.com",
    name: "Alex Morgan",
    nonce,
    ...over,
  });

  it("starts with PKCE S256, a nonce and a state bound to the browser", async () => {
    const { start, authorize, state, stateCookie } = await signInWith("google", google());
    expect(start.statusCode).toBe(302);
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(authorize.searchParams.get("scope")).toBe("openid email profile");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("redirect_uri")).toBe("http://localhost:4000/v1/auth/google/callback");
    expect(stateCookie.value).toBe(state);
    expect(stateCookie.httpOnly).toBe(true);

    // The token request carried the verifier that matches the challenge.
    const verifier = tokenRequests[0]!.get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(authorize.searchParams.get("code_challenge"));
  });

  it("creates the user, signs them in and redirects to the requested page", async () => {
    const { callback } = await signInWith("google", google());
    expect(callback.statusCode).toBe(303);
    expect(callback.headers.location).toBe("http://localhost:3000/inbox");
    const session = callback.cookies.find((c) => c.name === "cb_session")!;
    expect(session.httpOnly).toBe(true);
    expect(session.sameSite).toBe("Lax");

    const me = await t.app.inject({ method: "GET", url: "/v1/me", cookies: { cb_session: session.value } });
    expect(me.json().user).toMatchObject({ email: "alex@example.com", name: "Alex Morgan" });
    const audit = await t.db.select().from(schema.auditLog);
    expect(audit.map((a) => a.action)).toEqual(["user.signup"]);
  });

  it("signs a returning user in to the same account", async () => {
    await signInWith("google", google());
    await signInWith("google", google());
    expect(await t.db.select().from(schema.users)).toHaveLength(1);
  });

  it("signs in with Microsoft on the common tenant", async () => {
    const { callback } = await signInWith("microsoft", microsoft());
    expect(callback.headers.location).toBe("http://localhost:3000/inbox");
    const [identity] = await t.db.select().from(schema.authIdentities);
    expect(identity).toMatchObject({ method: "microsoft", subject: `${TID}:ms-oid-1` });
  });

  const sessionOf = (res: { cookies: { name: string; value: string }[] }) =>
    res.cookies.find((c) => c.name === "cb_session")?.value;
  const meFor = async (cookie: string) =>
    (await t.app.inject({ method: "GET", url: "/v1/me", cookies: { cb_session: cookie } })).json().user;

  it("records each identity's email and whether the provider verified it", async () => {
    await signInWith("google", google());
    await signInWith("microsoft", microsoft({ preferred_username: "alex@other.example", oid: "ms-oid-2" }));
    const rows = await t.db.select().from(schema.authIdentities);
    expect(rows.map((r) => [r.method, r.email, r.emailVerified]).sort()).toEqual([
      ["google", "alex@example.com", true],
      ["microsoft", "alex@other.example", false],
    ]);
  });

  describe("account pre-hijacking, same email at both providers", () => {
    it("Google first, then Microsoft: the Microsoft sign-in is refused and joins nothing", async () => {
      const victim = await signInWith("google", google());
      const attacker = await signInWith("microsoft", microsoft());

      expect(attacker.callback.headers.location).toBe("http://localhost:3000/sign-in?error=email_in_use");
      expect(sessionOf(attacker.callback)).toBeUndefined();
      const identities = await t.db.select().from(schema.authIdentities);
      expect(identities.map((i) => i.method)).toEqual(["google"]);
      expect((await meFor(sessionOf(victim.callback)!)).email).toBe("alex@example.com");
    });

    it("Microsoft first, then Google: the Google owner gets a separate account the attacker can't reach", async () => {
      const attacker = await signInWith("microsoft", microsoft());
      const victim = await signInWith("google", google());

      expect(victim.callback.headers.location).toBe("http://localhost:3000/inbox");
      const attackerUser = await meFor(sessionOf(attacker.callback)!);
      const victimUser = await meFor(sessionOf(victim.callback)!);
      expect(victimUser.id).not.toBe(attackerUser.id);

      const users = await t.db.select().from(schema.users);
      expect(users.map((u) => [u.id === victimUser.id, u.emailVerified]).sort()).toEqual([
        [false, false],
        [true, true],
      ]);
      const identities = await t.db.select().from(schema.authIdentities);
      expect(identities.find((i) => i.method === "microsoft")!.userId).toBe(attackerUser.id);
      expect(identities.find((i) => i.method === "google")!.userId).toBe(victimUser.id);
    });

    it("an unverified Google email joins nothing either", async () => {
      await signInWith("microsoft", microsoft());
      const { callback } = await signInWith("google", google({ email_verified: false }));
      expect(callback.headers.location).toContain("error=email_in_use");
      expect(await t.db.select().from(schema.users)).toHaveLength(1);
    });
  });

  describe("the linking rule", () => {
    const identity = (over: Partial<OidcIdentity> = {}): OidcIdentity => ({
      method: "microsoft",
      subject: `${TID}:ms-oid-1`,
      email: "alex@example.com",
      emailVerified: true,
      name: null,
      ...over,
    });

    it("joins only when the incoming identity and the account's email are both verified", async () => {
      await signInWith("google", google());
      const [owner] = await t.db.select().from(schema.users);
      const result = await findOrCreateUser(t.db, identity(), t.config.auditHmacKey);
      expect(result).toEqual({ userId: owner!.id, created: false });
      const audit = await t.db.select().from(schema.auditLog);
      expect(audit.map((a) => a.action).sort()).toEqual(["identity.link", "user.signup"]);
    });

    it("never joins an account whose email came from an unverified identity", async () => {
      await signInWith("microsoft", microsoft());
      const result = await findOrCreateUser(t.db, identity({ method: "google", subject: "google-sub-9" }), t.config.auditHmacKey);
      expect(result.created).toBe(true);
    });

    it("refuses a second account at the same provider for a verified address", async () => {
      await signInWith("google", google());
      await expect(
        findOrCreateUser(t.db, identity({ method: "google", subject: "google-sub-2" }), t.config.auditHmacKey),
      ).rejects.toBeInstanceOf(AccountConflictError);
    });

    it("keeps a known identity on its account when its email changes", async () => {
      await signInWith("google", google());
      await signInWith("google", google({ email: "alex@new.example" }));
      const [row] = await t.db.select().from(schema.authIdentities);
      expect(row!.email).toBe("alex@new.example");
      expect(await t.db.select().from(schema.users)).toHaveLength(1);
    });
  });

  it.each([
    ["a wrong nonce", google({ nonce: "other" })],
    ["a wrong audience", google({ aud: "someone-else" })],
    ["a wrong issuer", google({ iss: "https://evil.example" })],
  ])("rejects an ID token with %s", async (_label, claims) => {
    const { callback } = await signInWith("google", claims);
    expect(callback.headers.location).toBe("http://localhost:3000/sign-in?error=sign_in_failed");
    expect(await t.db.select().from(schema.users)).toHaveLength(0);
  });

  it("rejects a Microsoft token whose issuer names another tenant", async () => {
    const { callback } = await signInWith("microsoft", microsoft({ iss: "https://login.microsoftonline.com/other-tenant/v2.0" }));
    expect(callback.headers.location).toContain("error=sign_in_failed");
  });

  it("rejects a callback whose state does not match the browser cookie", async () => {
    const start = await t.app.inject({ method: "GET", url: "/v1/auth/google/start" });
    const state = new URL(start.headers.location as string).searchParams.get("state")!;
    const res = await t.app.inject({
      method: "GET",
      url: `/v1/auth/google/callback?code=x&state=${state}`,
      cookies: { cb_oauth_state: "attacker-state" },
    });
    expect(res.headers.location).toContain("error=state_mismatch");
    expect(tokenRequests).toHaveLength(0);
  });

  it("accepts each state only once", async () => {
    const { state, stateCookie } = await signInWith("google", google());
    const replay = await t.app.inject({
      method: "GET",
      url: `/v1/auth/google/callback?code=auth-code&state=${state}`,
      cookies: { cb_oauth_state: stateCookie.value },
    });
    expect(replay.headers.location).toContain("error=state_expired");
  });

  it("passes on a user who declined consent", async () => {
    const res = await t.app.inject({ method: "GET", url: "/v1/auth/google/callback?error=access_denied" });
    expect(res.headers.location).toBe("http://localhost:3000/sign-in?error=access_denied");
  });

  it("ignores redirect targets outside the app", async () => {
    const { callback } = await signInWith("google", google(), "//evil.com");
    expect(callback.headers.location).toBe("http://localhost:3000/");
  });
});
