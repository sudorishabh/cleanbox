import { describe, expect, it } from "vitest";
import { createGmailProvider, pkceChallenge, ProviderError, type ProviderContext } from "../src";
import { fullMessage, meetingMessage, plainAndHtml, sentMessage } from "./fixtures";

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;

/** A fetch that answers from routes and records every request. */
function fakeFetch(route: Route) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const doFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return route(url, init);
  }) as typeof fetch;
  return { doFetch, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const idToken = (claims: Record<string, unknown>) =>
  `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

const ctx: ProviderContext = { mailboxId: "mb-1", getAccessToken: async () => "access-1" };
const make = (route: Route) => {
  const f = fakeFetch(route);
  return { gmail: createGmailProvider({ clientId: "mail-client", clientSecret: "s", fetch: f.doFetch }), calls: f.calls };
};

describe("Gmail OAuth", () => {
  it("asks for offline access, the frozen scopes and PKCE", () => {
    const { gmail } = make(() => json({}));
    const url = new URL(
      gmail.authorizeUrl({ state: "st", codeChallenge: pkceChallenge("v"), redirectUri: "http://localhost:4000/cb", loginHint: "a@b.c" }),
    );
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("login_hint")).toBe("a@b.c");
    expect(url.searchParams.get("scope")!.split(" ")).toEqual([
      "openid",
      "email",
      "profile",
      "https://www.googleapis.com/auth/gmail.modify",
      "https://www.googleapis.com/auth/calendar.events.owned",
    ]);
  });

  it("exchanges the code and reads the mailbox identity from the ID token", async () => {
    const { gmail, calls } = make(() =>
      json({
        access_token: "at",
        refresh_token: "rt",
        expires_in: 3600,
        scope: "openid https://www.googleapis.com/auth/gmail.modify",
        id_token: idToken({ iss: "https://accounts.google.com", aud: "mail-client", sub: "g-1", email: "Alex@Example.com" }),
      }),
    );
    const { tokens, profile } = await gmail.exchangeCode({ code: "c", codeVerifier: "v", redirectUri: "r" });
    expect(profile).toEqual({ providerAccountId: "g-1", email: "alex@example.com", name: undefined });
    expect(tokens).toMatchObject({ accessToken: "at", refreshToken: "rt", scopes: ["openid", "https://www.googleapis.com/auth/gmail.modify"] });
    expect(new URLSearchParams(String(calls[0]!.init.body)).get("code_verifier")).toBe("v");
  });

  it("rejects an ID token issued to another client", async () => {
    const { gmail } = make(() =>
      json({ access_token: "at", refresh_token: "rt", expires_in: 1, id_token: idToken({ iss: "https://accounts.google.com", aud: "other", sub: "x", email: "x@y.z" }) }),
    );
    await expect(gmail.exchangeCode({ code: "c", codeVerifier: "v", redirectUri: "r" })).rejects.toMatchObject({ code: "invalid-request" });
  });

  it("keeps the refresh token when Google doesn't rotate it", async () => {
    const { gmail } = make(() => json({ access_token: "at2", expires_in: 3600, scope: "a b" }));
    expect(await gmail.refresh("rt-old")).toMatchObject({ accessToken: "at2", refreshToken: "rt-old" });
  });

  it("treats a revoked refresh token as auth-revoked", async () => {
    const { gmail } = make(() => json({ error: "invalid_grant" }, 400));
    await expect(gmail.refresh("rt")).rejects.toMatchObject({ code: "auth-revoked" });
  });

  it("revokes, and accepts a token that is already gone", async () => {
    const { gmail, calls } = make(() => json({ error: "invalid_token" }, 400));
    await expect(gmail.revoke("rt")).resolves.toBeUndefined();
    expect(calls[0]!.url.toString()).toBe("https://oauth2.googleapis.com/revoke");
  });
});

describe("Gmail reading", () => {
  it("lists thread ids since a date, without chats, with paging and an estimate", async () => {
    const { gmail, calls } = make(() => json({ threads: [{ id: "t1" }, { id: "t2" }], nextPageToken: "p2", resultSizeEstimate: 840 }));
    const page = await gmail.listThreadIds(ctx, { since: new Date("2026-10-01T00:00:00Z"), pageToken: "p1", pageSize: 100 });
    expect(page).toEqual({ items: ["t1", "t2"], nextPageToken: "p2", estimatedTotal: 840 });
    const { url, init } = calls[0]!;
    expect(url.searchParams.get("q")).toBe("after:1790812800 -in:chats");
    expect(url.searchParams.get("pageToken")).toBe("p1");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer access-1");
  });

  it("reads a thread's metadata without body data, oldest first", async () => {
    const { gmail, calls } = make(() => json({ messages: [meetingMessage, sentMessage] }));
    const messages = await gmail.getThread(ctx, "t1");
    expect(messages.map((m) => m.providerMessageId)).toEqual(["m1", "m2"]);
    const fields = calls[0]!.url.searchParams.get("fields")!;
    expect(fields).toContain("body/size");
    expect(fields).not.toContain("body/data");
    expect(fields).not.toMatch(/body\)|body,/);
  });

  it("fetches bodies only when asked, one message at a time", async () => {
    const { gmail, calls } = make((url) => json(fullMessage(url.pathname.split("/").pop()!, plainAndHtml)));
    const bodies = await gmail.getBodies(ctx, ["m1", "m2"]);
    expect(bodies.map((b) => [b.providerMessageId, b.text])).toEqual([
      ["m1", "Hi Alex,\nSee you Thursday."],
      ["m2", "Hi Alex,\nSee you Thursday."],
    ]);
    expect(calls.every((c) => c.url.searchParams.get("format") === "full")).toBe(true);
  });

  it("reads the history cursor and searches at Google", async () => {
    const { gmail, calls } = make((url) => (url.pathname.endsWith("/profile") ? json({ historyId: "9912" }) : json({ threads: [{ id: "t7" }] })));
    expect(await gmail.currentCursor(ctx, { since: new Date(0) })).toBe("9912");
    expect(await gmail.search(ctx, "invoice from:acme", 50)).toEqual(["t7"]);
    expect(calls[1]!.url.searchParams.get("q")).toBe("invoice from:acme");
  });
});

describe("Gmail errors", () => {
  const failWith = (status: number, body: string, headers: Record<string, string> = {}) =>
    make(() => new Response(body, { status, headers })).gmail.getThread(ctx, "t1").catch((e: unknown) => e);

  it.each([
    [429, "", { "retry-after": "7" }, "rate-limited", 7000],
    [403, '{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}', {}, "rate-limited", undefined],
    [403, '{"error":{"errors":[{"reason":"insufficientPermissions"}]}}', {}, "auth-revoked", undefined],
    [401, "", {}, "auth-revoked", undefined],
    [404, "", {}, "not-found", undefined],
    [503, "", {}, "transient", undefined],
    [400, "", {}, "invalid-request", undefined],
  ])("maps %i to a ProviderError", async (status, body, headers, code, retry) => {
    const error = await failWith(status, body, headers);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code, retryAfterMs: retry });
  });

  it("never copies the response body into the error", async () => {
    const error = (await failWith(500, "Subject: Quarterly figures for Acme")) as Error;
    expect(error.message).toBe("gmail threads.get: 500");
  });

  it("maps a network failure to transient", async () => {
    const { gmail } = make(() => {
      throw new TypeError("fetch failed");
    });
    await expect(gmail.currentCursor(ctx, { since: new Date(0) })).rejects.toMatchObject({ code: "transient" });
  });
});
