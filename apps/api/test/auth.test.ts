import { schema } from "@clearbox/db";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

  it("refuses a Microsoft sign-in whose email belongs to an existing account", async () => {
    await signInWith("google", google());
    const { callback } = await signInWith("microsoft", microsoft());
    expect(callback.headers.location).toBe("http://localhost:3000/sign-in?error=email_in_use");
    expect(callback.cookies.find((c) => c.name === "cb_session")).toBeUndefined();
  });

  it("links a verified Google sign-in to an existing account with that email", async () => {
    await signInWith("microsoft", microsoft());
    await signInWith("google", google());
    expect(await t.db.select().from(schema.users)).toHaveLength(1);
    expect(await t.db.select().from(schema.authIdentities)).toHaveLength(2);
  });

  it("does not link an unverified Google email", async () => {
    await signInWith("microsoft", microsoft());
    const { callback } = await signInWith("google", google({ email_verified: false }));
    expect(callback.headers.location).toContain("error=email_in_use");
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
