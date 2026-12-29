import { describe, expect, it } from "vitest";
import { createOutlookProvider, moveTarget, normalizeScopes, pkceChallenge, type ProviderContext } from "../src";
import type { GraphMessage } from "../src/outlook/parse";

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;

function fakeFetch(route: Route) {
  const calls: { url: URL; method: string; body: unknown; headers: Record<string, string> }[] = [];
  const doFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const raw = init.body;
    calls.push({
      url,
      method: init.method ?? "GET",
      body: typeof raw === "string" ? JSON.parse(raw) : raw,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    return route(url, init);
  }) as typeof fetch;
  return { doFetch, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const empty = (status = 202) => new Response(null, { status });

const ctx: ProviderContext = { mailboxId: "mb-1", getAccessToken: async () => "access-1" };
const FOLDER_IDS: Record<string, string> = {
  inbox: "f-inbox",
  archive: "f-archive",
  junkemail: "f-junk",
  sentitems: "f-sent",
  deleteditems: "f-deleted",
  drafts: "f-drafts",
};

/** Answers the well-known folder lookups, then defers to `route`. */
const make = (route: Route) => {
  const f = fakeFetch((url, init) => {
    const folder = /\/me\/mailFolders\/([a-z]+)$/.exec(url.pathname)?.[1];
    if (folder && FOLDER_IDS[folder]) return json({ id: FOLDER_IDS[folder] });
    return route(url, init);
  });
  const outlook = createOutlookProvider({
    clientId: "ms-client",
    clientSecret: "s",
    tenant: "common",
    fetch: f.doFetch,
    now: () => new Date("2026-12-29T10:00:00Z"),
  });
  return { outlook, calls: f.calls, graphCalls: () => f.calls.filter((c) => !c.url.pathname.includes("/mailFolders/") || c.url.pathname.endsWith("/delta")) };
};

const reply: GraphMessage = {
  "@odata.type": "#microsoft.graph.eventMessage",
  id: "m2",
  conversationId: "conv-1",
  internetMessageId: "<abc123@mail.acme.com>",
  subject: "Re: Q3 review",
  bodyPreview: "Can we move Thursday's review\r\n to 3pm?",
  from: { emailAddress: { name: "Priya Shah", address: "Priya.Shah@Acme.com" } },
  toRecipients: [{ emailAddress: { name: "alex@example.com", address: "alex@example.com" } }],
  ccRecipients: [{ emailAddress: { address: "ops@acme.com" } }, { emailAddress: { address: null } }],
  receivedDateTime: "2026-12-28T09:00:00Z",
  parentFolderId: "f-inbox",
  categories: ["Finance"],
  isRead: false,
  isDraft: false,
  flag: { flagStatus: "flagged" },
  inferenceClassification: "focused",
  internetMessageHeaders: [
    { name: "In-Reply-To", value: "<first@mail.example.com>" },
    { name: "List-Unsubscribe", value: "<https://acme.com/u?x=1>, <mailto:u@acme.com>" },
    { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
    { name: "Precedence", value: "bulk" },
  ],
  attachments: [
    { name: "deck.pdf", contentType: "application/pdf", size: 204800, isInline: false },
    { name: "logo.png", contentType: "image/png", size: 3000, isInline: true },
  ],
};
const first: GraphMessage = {
  id: "m1",
  conversationId: "conv-1",
  internetMessageId: "<first@mail.example.com>",
  subject: "Q3 review",
  bodyPreview: "Sharing the Q3 numbers",
  from: { emailAddress: { name: "Alex", address: "alex@example.com" } },
  toRecipients: [{ emailAddress: { address: "priya.shah@acme.com" } }],
  receivedDateTime: "2026-12-27T09:00:00Z",
  parentFolderId: "f-sent",
  isRead: true,
  isDraft: false,
  flag: { flagStatus: "notFlagged" },
};
const draft: GraphMessage = { id: "m3", conversationId: "conv-1", isDraft: true, parentFolderId: "f-drafts", receivedDateTime: "2026-12-29T09:00:00Z" };

describe("Outlook OAuth", () => {
  it("asks for the frozen scopes with PKCE at the configured tenant", () => {
    const { outlook } = make(() => json({}));
    const url = new URL(outlook.authorizeUrl({ state: "st", codeChallenge: pkceChallenge("v"), redirectUri: "http://localhost:4000/cb" }));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    expect(url.searchParams.get("scope")!.split(" ")).toEqual(["offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"]);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("prompt")).toBe("select_account");
    const hinted = new URL(outlook.authorizeUrl({ state: "st", codeChallenge: "c", redirectUri: "r", loginHint: "a@b.c" }));
    expect(hinted.searchParams.get("login_hint")).toBe("a@b.c");
    expect(hinted.searchParams.has("prompt")).toBe(false);
  });

  it("exchanges the code and reads the mailbox identity from Graph", async () => {
    const { outlook, calls } = make((url) =>
      url.hostname === "login.microsoftonline.com"
        ? json({
            access_token: "at",
            refresh_token: "rt",
            expires_in: 3600,
            scope: "https%3A%2F%2Fgraph.microsoft.com%2Fmail.readwrite https://graph.microsoft.com/Mail.Send offline_access",
          })
        : json({ id: "oid-1", mail: null, userPrincipalName: "Alex@Outlook.com", displayName: "Alex" }),
    );
    const { tokens, profile } = await outlook.exchangeCode({ code: "c", codeVerifier: "v", redirectUri: "r" });
    expect(profile).toEqual({ providerAccountId: "oid-1", email: "alex@outlook.com", name: "Alex" });
    expect(tokens.scopes).toEqual(["Mail.ReadWrite", "Mail.Send", "offline_access"]);
    expect(new URLSearchParams(String(calls[0]!.body)).get("code_verifier")).toBe("v");
    expect(calls[1]!.headers.authorization).toBe("Bearer at");
  });

  it("keeps the rotated refresh token, and treats invalid_grant as revoked", async () => {
    const rotated = make(() => json({ access_token: "at2", refresh_token: "rt-new", expires_in: 3600 }));
    expect(await rotated.outlook.refresh("rt-old")).toMatchObject({ accessToken: "at2", refreshToken: "rt-new" });
    const kept = make(() => json({ access_token: "at2", expires_in: 3600 }));
    // No scope field: Microsoft grants all the scopes asked for or none.
    expect(await kept.outlook.refresh("rt-old")).toMatchObject({
      refreshToken: "rt-old",
      scopes: ["offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"],
    });
    const revoked = make(() => json({ error: "invalid_grant" }, 400));
    await expect(revoked.outlook.refresh("rt")).rejects.toMatchObject({ code: "auth-revoked" });
  });

  it("normalizes granted scopes", () => {
    expect(normalizeScopes("https://graph.microsoft.com/User.Read openid MAIL.SEND")).toEqual(["User.Read", "openid", "Mail.Send"]);
    expect(normalizeScopes(undefined)).toEqual([]);
  });
});

describe("Outlook reading", () => {
  it("reads a conversation as metadata, oldest first, without drafts", async () => {
    const { outlook, calls } = make(() => json({ value: [reply, draft, first] }));
    const messages = await outlook.getThread(ctx, "conv-'1");
    expect(messages.map((m) => m.providerMessageId)).toEqual(["m1", "m2"]);
    expect(messages[1]).toEqual({
      providerMessageId: "m2",
      providerThreadId: "conv-1",
      internetMessageId: "abc123@mail.acme.com",
      inReplyTo: "first@mail.example.com",
      subject: "Re: Q3 review",
      snippet: "Can we move Thursday's review to 3pm?",
      from: { name: "Priya Shah", email: "priya.shah@acme.com" },
      to: [{ email: "alex@example.com" }],
      cc: [{ email: "ops@acme.com" }],
      sentAt: new Date("2026-12-28T09:00:00Z"),
      sentByUser: false,
      labels: ["inbox", "Finance"],
      inInbox: true,
      isSpam: false,
      isRead: false,
      isStarred: true,
      attachments: [{ filename: "deck.pdf", mimeType: "application/pdf", sizeBytes: 204800 }],
      listUnsubscribe: { url: "https://acme.com/u?x=1", mailto: "mailto:u@acme.com", oneClick: true },
      listId: undefined,
      automated: true,
      hasCalendarPart: true,
      providerCategoryHint: "focused",
    });
    expect(messages[0]).toMatchObject({ sentByUser: true, inInbox: false, labels: ["sentitems"], isStarred: false });
    const list = calls.find((c) => c.url.pathname === "/v1.0/me/messages")!;
    expect(list.url.searchParams.get("$filter")).toBe("conversationId eq 'conv-''1'");
    expect(list.url.searchParams.has("$orderby")).toBe(false);
    expect(list.headers.prefer).toContain('IdType="ImmutableId"');
  });

  it("reports a conversation with no messages as not-found", async () => {
    const { outlook } = make(() => json({ value: [draft] }));
    await expect(outlook.getThread(ctx, "conv-1")).rejects.toMatchObject({ code: "not-found" });
  });

  it("lists conversations in the window, leaving out drafts, spam and trash", async () => {
    const { outlook, calls } = make(() =>
      json({
        value: [
          { id: "a", conversationId: "c1", parentFolderId: "f-inbox" },
          { id: "b", conversationId: "c1", parentFolderId: "f-sent" },
          { id: "c", conversationId: "c2", parentFolderId: "f-junk" },
          { id: "d", conversationId: "c3", parentFolderId: "f-deleted" },
          { id: "e", conversationId: "c4", parentFolderId: "f-drafts", isDraft: true },
          { id: "f", conversationId: "c5", parentFolderId: "custom" },
        ],
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/messages?$skip=50",
        "@odata.count": 120,
      }),
    );
    const page = await outlook.listThreadIds(ctx, { since: new Date("2026-12-01T00:00:00Z"), pageSize: 50 });
    expect(page).toEqual({ items: ["c1", "c5"], nextPageToken: "https://graph.microsoft.com/v1.0/me/messages?$skip=50", estimatedTotal: 120 });
    const list = calls.find((c) => c.url.pathname === "/v1.0/me/messages")!;
    expect(list.url.searchParams.get("$filter")).toBe("receivedDateTime ge 2026-12-01T00:00:00.000Z");
    expect(list.url.searchParams.get("$orderby")).toBe("receivedDateTime desc");

    await outlook.listThreadIds(ctx, { since: new Date(0), pageToken: page.nextPageToken, pageSize: 50 });
    expect(calls.at(-1)!.url.toString()).toBe("https://graph.microsoft.com/v1.0/me/messages?$skip=50");
  });

  it("refuses to send the token to a link outside Graph", async () => {
    const { outlook, calls } = make(() => json({ value: [] }));
    await expect(outlook.listThreadIds(ctx, { since: new Date(0), pageToken: "https://evil.example/steal", pageSize: 50 })).rejects.toMatchObject({
      code: "invalid-request",
    });
    expect(calls.some((c) => c.url.hostname === "evil.example")).toBe(false);
  });

  it("asks Graph for plain-text bodies", async () => {
    const { outlook, calls } = make(() => json({ body: { contentType: "text", content: "Hi Alex,\r\nSee you at 3.\r\n" } }));
    expect(await outlook.getBodies(ctx, ["m2"])).toEqual([{ providerMessageId: "m2", text: "Hi Alex,\nSee you at 3." }]);
    expect(calls[0]!.headers.prefer).toContain('outlook.body-content-type="text"');
  });

  it("searches and returns conversations", async () => {
    const { outlook, calls } = make(() => json({ value: [{ conversationId: "c1" }, { conversationId: "c1" }, { conversationId: "c2" }] }));
    expect(await outlook.search(ctx, 'invoice "march"', 10)).toEqual(["c1", "c2"]);
    expect(calls[0]!.url.searchParams.get("$search")).toBe('"invoice  march"');
  });
});

describe("Outlook changes", () => {
  const link = (folder: string, token: string) => `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?$deltatoken=${token}`;

  it("takes a cursor of one delta link per tracked folder, within the window", async () => {
    const { outlook, calls } = make((url) => {
      const folder = url.pathname.split("/")[4]!;
      if (url.searchParams.get("$skiptoken")) return json({ value: [{ id: "x" }], "@odata.deltaLink": link(folder, "d1") });
      if (folder === "archive") return json({ error: { code: "ErrorItemNotFound" } }, 404);
      return json({ value: [{ id: "y" }], "@odata.nextLink": `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?$skiptoken=s` });
    });
    const cursor = JSON.parse(await outlook.currentCursor(ctx, { since: new Date("2026-12-01T00:00:00Z") }));
    expect(cursor).toEqual({
      v: 1,
      links: { inbox: link("inbox", "d1"), junkemail: link("junkemail", "d1"), sentitems: link("sentitems", "d1"), deleteditems: link("deleteditems", "d1") },
    });
    const firstRound = calls.find((c) => c.url.pathname.endsWith("/inbox/messages/delta") && !c.url.search.includes("skiptoken"))!;
    expect(firstRound.url.searchParams.get("$filter")).toBe("receivedDateTime ge 2026-12-01T00:00:00.000Z");
    expect(firstRound.url.searchParams.get("$select")).toBe("id,conversationId");
    expect(firstRound.headers.prefer).toContain("odata.maxpagesize=200");
  });

  it("returns changed conversations, and messages deleted for good, not moved", async () => {
    const cursor = JSON.stringify({ v: 1, links: { inbox: link("inbox", "a"), archive: link("archive", "a") } });
    const { outlook } = make((url) => {
      if (url.pathname.includes("/inbox/"))
        return json({ value: [{ id: "m1", conversationId: "c1" }, { id: "m2", "@removed": { reason: "deleted" } }, { id: "m9", "@removed": { reason: "deleted" } }], "@odata.deltaLink": link("inbox", "b") });
      return json({ value: [{ id: "m2", conversationId: "c2" }], "@odata.deltaLink": link("archive", "b") });
    });
    expect(await outlook.getChanges(ctx, cursor)).toEqual({
      kind: "changes",
      providerThreadIds: ["c1", "c2"],
      removedMessageIds: ["m9"],
      nextCursor: JSON.stringify({ v: 1, links: { inbox: link("inbox", "b"), archive: link("archive", "b") } }),
    });
  });

  it.each([
    ["410 Gone", () => json({ error: { code: "SyncStateInvalid" } }, 410)],
    ["syncStateNotFound", () => json({ error: { code: "syncStateNotFound" } }, 400)],
  ])("asks for a resync on %s", async (_name, answer) => {
    const { outlook } = make(answer);
    expect(await outlook.getChanges(ctx, JSON.stringify({ v: 1, links: { inbox: link("inbox", "a") } }))).toEqual({ kind: "resync-required" });
  });

  it("asks for a resync on a cursor it can't read", async () => {
    const { outlook } = make(() => json({}));
    expect(await outlook.getChanges(ctx, "12345")).toEqual({ kind: "resync-required" });
  });

  it("maps throttling to rate-limited with the wait", async () => {
    const { outlook } = make(() => json({ error: { code: "TooManyRequests" } }, 429, { "retry-after": "7" }));
    await expect(outlook.getChanges(ctx, JSON.stringify({ v: 1, links: { inbox: link("inbox", "a") } }))).rejects.toMatchObject({
      code: "rate-limited",
      retryAfterMs: 7000,
    });
  });
});

describe("Outlook writing", () => {
  const conversation = (messages: GraphMessage[]) => (url: URL, init: RequestInit) =>
    url.pathname === "/v1.0/me/messages" && (init.method ?? "GET") === "GET" ? json({ value: messages }) : json({ id: "moved" }, 201);

  it("maps Done, Reopen, Spam and Not spam onto folder moves", () => {
    expect(moveTarget([{ kind: "archive" }], "inbox")).toBe("archive");
    expect(moveTarget([{ kind: "archive" }], "archive")).toBeUndefined();
    expect(moveTarget([{ kind: "unarchive" }], "archive")).toBe("inbox");
    expect(moveTarget([{ kind: "unarchive" }], undefined)).toBe("inbox");
    expect(moveTarget([{ kind: "spam" }], "archive")).toBe("junkemail");
    expect(moveTarget([{ kind: "not-spam" }], "junkemail")).toBe("inbox");
    expect(moveTarget([{ kind: "not-spam" }], "archive")).toBeUndefined();
    expect(moveTarget([{ kind: "archive" }, { kind: "unarchive" }], "inbox")).toBeUndefined();
    for (const kept of ["sentitems", "drafts", "deleteditems"] as const) expect(moveTarget([{ kind: "spam" }], kept)).toBeUndefined();
  });

  it("archives the inbox messages of a conversation and leaves sent mail alone", async () => {
    const { outlook, calls } = make(conversation([reply, first]));
    await outlook.applyActions(ctx, "conv-1", [{ kind: "archive" }, { kind: "read", value: true }]);
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => [c.method, c.url.pathname, c.body])).toEqual([
      ["PATCH", "/v1.0/me/messages/m2", { isRead: true }],
      ["POST", "/v1.0/me/messages/m2/move", { destinationId: "archive" }],
    ]);
  });

  it("flags the newest message to star, and clears every flag to unstar", async () => {
    const older = { ...first, parentFolderId: "f-inbox", flag: { flagStatus: "flagged" } };
    const newer = { ...reply, flag: { flagStatus: "notFlagged" } };
    const star = make(conversation([older, newer]));
    await star.outlook.applyActions(ctx, "conv-1", [{ kind: "star", value: true }]);
    expect(star.calls.filter((c) => c.method === "PATCH").map((c) => [c.url.pathname, c.body])).toEqual([
      ["/v1.0/me/messages/m2", { flag: { flagStatus: "flagged" } }],
    ]);
    const unstar = make(conversation([older, newer]));
    await unstar.outlook.applyActions(ctx, "conv-1", [{ kind: "star", value: false }]);
    expect(unstar.calls.filter((c) => c.method === "PATCH").map((c) => [c.url.pathname, c.body])).toEqual([
      ["/v1.0/me/messages/m1", { flag: { flagStatus: "notFlagged" } }],
    ]);
  });

  it("drafts a reply with createReply on the message it answers, then sends it", async () => {
    const { outlook, calls } = make((url, init) => {
      if (url.pathname === "/v1.0/me/messages") return json({ value: [{ id: "m2", conversationId: "conv-1" }] });
      if (url.pathname.endsWith("/createReply")) return json({ id: "d1", conversationId: "conv-1", isDraft: true }, 201);
      if (url.pathname === "/v1.0/me/messages/d1" && (init.method ?? "GET") === "GET") return json({ id: "d1", conversationId: "conv-1", isDraft: true });
      return empty();
    });
    const sent = await outlook.send(ctx, {
      from: { email: "alex@example.com" },
      to: ["Priya Shah <priya.shah@acme.com>"],
      cc: [],
      subject: "Re: Q3 review",
      text: "3pm works.",
      reply: { providerThreadId: "conv-1", inReplyTo: "abc123@mail.acme.com", references: [] },
    });
    expect(sent).toEqual({ providerMessageId: "d1", providerThreadId: "conv-1" });
    expect(calls[0]!.url.searchParams.get("$filter")).toBe("internetMessageId eq '<abc123@mail.acme.com>'");
    expect(calls[1]!.url.pathname).toBe("/v1.0/me/messages/m2/createReply");
    expect(calls[1]!.body).toEqual({
      message: {
        subject: "Re: Q3 review",
        body: { contentType: "text", content: "3pm works." },
        toRecipients: [{ emailAddress: { name: "Priya Shah", address: "priya.shah@acme.com" } }],
        ccRecipients: [],
      },
    });
    expect(calls.at(-1)!.url.pathname).toBe("/v1.0/me/messages/d1/send");
  });

  it("drafts a new message for Send later", async () => {
    const { outlook, calls } = make(() => json({ id: "d2", conversationId: "conv-9", isDraft: true }, 201));
    expect(await outlook.createDraft(ctx, { from: { email: "a@b.c" }, to: ["x@y.z"], cc: ["c@d.e"], subject: "Hello", text: "Hi" })).toEqual({
      providerDraftId: "d2",
    });
    expect(calls[0]!.url.pathname).toBe("/v1.0/me/messages");
    expect(calls[0]!.body).toMatchObject({ subject: "Hello", ccRecipients: [{ emailAddress: { address: "c@d.e" } }] });
  });

  it("reports a deleted draft as not-found, and doesn't send a draft twice", async () => {
    const gone = make(() => json({ error: { code: "ErrorItemNotFound" } }, 404));
    await expect(gone.outlook.sendDraft(ctx, "d1")).rejects.toMatchObject({ code: "not-found" });
    const already = make(() => json({ id: "d1", conversationId: "conv-1", isDraft: false }));
    expect(await already.outlook.sendDraft(ctx, "d1")).toEqual({ providerMessageId: "d1", providerThreadId: "conv-1" });
    expect(already.calls.some((c) => c.url.pathname.endsWith("/send"))).toBe(false);
  });

  it("keeps the draft when a send fails in a way that may have sent it", async () => {
    const { outlook, calls } = make((url, init) => {
      if (url.pathname.endsWith("/send")) return json({ error: {} }, 503);
      if ((init.method ?? "GET") === "GET") return json({ id: "d1", conversationId: "c", isDraft: true });
      return json({ id: "d1", conversationId: "c", isDraft: true }, 201);
    });
    await expect(outlook.send(ctx, { from: { email: "a@b.c" }, to: ["x@y.z"], cc: [], subject: "s", text: "t" })).rejects.toMatchObject({ code: "transient" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

describe("Outlook push", () => {
  const target = { kind: "webhook" as const, notificationUrl: "https://api.example/v1/webhooks/graph", lifecycleUrl: "https://api.example/v1/webhooks/graph/lifecycle", clientState: "secret" };

  it("subscribes to the mailbox's messages for just under seven days", async () => {
    const { outlook, calls } = make((_url, init) => json({ id: "sub-1", expirationDateTime: JSON.parse(String(init.body)).expirationDateTime }, 201));
    const watch = await outlook.watch(ctx, target);
    expect(watch).toEqual({ watchId: "sub-1", expiresAt: new Date("2027-01-05T09:00:00Z") });
    expect(calls[0]!.body).toEqual({
      changeType: "created,updated,deleted",
      resource: "me/messages",
      notificationUrl: target.notificationUrl,
      lifecycleNotificationUrl: target.lifecycleUrl,
      clientState: "secret",
      expirationDateTime: "2027-01-05T09:00:00.000Z",
    });
  });

  it("renews a subscription, or makes a new one when Graph dropped it", async () => {
    const renew = make(() => json({ id: "sub-1", expirationDateTime: "2027-01-05T09:00:00Z" }));
    expect(await renew.outlook.watch(ctx, target, { watchId: "sub-1" })).toMatchObject({ watchId: "sub-1", renewed: true });
    expect(renew.calls[0]!.method).toBe("PATCH");

    const dropped = make((_url, init) => (init.method === "PATCH" ? json({}, 404) : json({ id: "sub-2", expirationDateTime: "2027-01-05T09:00:00Z" }, 201)));
    expect(await dropped.outlook.watch(ctx, target, { watchId: "sub-1" })).toEqual({ watchId: "sub-2", expiresAt: new Date("2027-01-05T09:00:00Z") });
  });

  it("refuses a Pub/Sub target and stops a subscription that may be gone", async () => {
    const { outlook, calls } = make(() => json({}, 404));
    await expect(outlook.watch(ctx, { kind: "pubsub", topicName: "t" })).rejects.toMatchObject({ code: "invalid-request" });
    await outlook.stopWatch(ctx, "sub-1");
    await outlook.stopWatch(ctx);
    expect(calls.map((c) => [c.method, c.url.pathname])).toEqual([["DELETE", "/v1.0/subscriptions/sub-1"]]);
  });
});
