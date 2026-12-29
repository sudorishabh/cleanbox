import { describe, expect, it } from "vitest";
import { createGmailProvider, labelChanges, ProviderError, type ProviderContext } from "../src";

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ctx: ProviderContext = { mailboxId: "mb-1", getAccessToken: async () => "access-1" };

function make(route: Route) {
  const calls: { url: URL; init: RequestInit; body?: Record<string, unknown> }[] = [];
  const doFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return route(url, init);
  }) as typeof fetch;
  return { gmail: createGmailProvider({ clientId: "c", clientSecret: "s", fetch: doFetch }), calls };
}

const msg = (id: string, threadId: string, labelIds?: string[]) => ({ id, threadId, labelIds });

describe("Gmail changes", () => {
  it("collects every thread touched across history pages and returns the newest cursor", async () => {
    const { gmail, calls } = make((url) =>
      url.searchParams.get("pageToken")
        ? json({ history: [{ labelsRemoved: [{ message: msg("m3", "t3") }] }], historyId: "120" })
        : json({
            history: [
              { messages: [msg("m1", "t1")], messagesAdded: [{ message: msg("m1", "t1", ["INBOX"]) }] },
              { labelsAdded: [{ message: msg("m2", "t2") }], messagesDeleted: [{ message: msg("m9", "t9") }] },
              { messagesAdded: [{ message: msg("c1", "chat", ["CHAT"]) }] },
            ],
            historyId: "110",
            nextPageToken: "p2",
          }),
    );
    const changes = await gmail.getChanges(ctx, "100");
    expect(changes).toEqual({ kind: "changes", providerThreadIds: expect.any(Array), nextCursor: "120" });
    if (changes.kind === "changes") expect(changes.providerThreadIds.sort()).toEqual(["t1", "t2", "t3", "t9"]);
    expect(calls[0]!.url.searchParams.get("startHistoryId")).toBe("100");
  });

  it("keeps the cursor when nothing changed", async () => {
    const { gmail } = make(() => json({ historyId: "100" }));
    expect(await gmail.getChanges(ctx, "100")).toEqual({ kind: "changes", providerThreadIds: [], nextCursor: "100" });
  });

  it("asks for a resync when Gmail no longer has the history", async () => {
    const { gmail } = make(() => json({ error: { code: 404 } }, 404));
    expect(await gmail.getChanges(ctx, "1")).toEqual({ kind: "resync-required" });
  });

  it("asks for a resync when a mailbox is too far behind", async () => {
    const { gmail, calls } = make(() => json({ history: [], historyId: "5", nextPageToken: "more" }));
    expect(await gmail.getChanges(ctx, "1")).toEqual({ kind: "resync-required" });
    expect(calls).toHaveLength(20);
  });
});

describe("Gmail actions", () => {
  it("maps app actions onto labels, last one winning", () => {
    expect(labelChanges([{ kind: "archive" }])).toEqual({ addLabelIds: [], removeLabelIds: ["INBOX"] });
    expect(labelChanges([{ kind: "spam" }])).toEqual({ addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] });
    expect(labelChanges([{ kind: "not-spam" }])).toEqual({ addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] });
    expect(labelChanges([{ kind: "read", value: true }, { kind: "star", value: true }])).toEqual({
      addLabelIds: ["STARRED"],
      removeLabelIds: ["UNREAD"],
    });
    expect(labelChanges([{ kind: "archive" }, { kind: "unarchive" }])).toEqual({ addLabelIds: ["INBOX"], removeLabelIds: [] });
  });

  it("changes a whole thread in one modify call, and skips a call that changes nothing", async () => {
    const { gmail, calls } = make(() => json({ id: "t1" }));
    await gmail.applyActions(ctx, "t1", [{ kind: "archive" }, { kind: "read", value: true }]);
    expect(calls[0]!.url.pathname).toBe("/gmail/v1/users/me/threads/t1/modify");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.body).toEqual({ addLabelIds: [], removeLabelIds: ["INBOX", "UNREAD"] });
    await gmail.applyActions(ctx, "t1", []);
    expect(calls).toHaveLength(1);
  });
});

describe("Gmail sending", () => {
  const mail = { from: { email: "alex@acme.com" }, to: ["priya@partner.com"], cc: [], subject: "Re: Q3", text: "Yes" };

  it("sends a reply in its thread", async () => {
    const { gmail, calls } = make(() => json({ id: "m-new", threadId: "t1" }));
    const res = await gmail.send(ctx, { ...mail, reply: { providerThreadId: "t1", inReplyTo: "<a@x.com>", references: [] } });
    expect(res).toEqual({ providerMessageId: "m-new", providerThreadId: "t1" });
    expect(calls[0]!.url.pathname).toBe("/gmail/v1/users/me/messages/send");
    expect(calls[0]!.body).toMatchObject({ threadId: "t1", raw: expect.any(String) });
  });

  it("saves a draft and sends it later", async () => {
    const { gmail, calls } = make((url) =>
      url.pathname.endsWith("/drafts/send") ? json({ id: "m-sent", threadId: "t-new" }) : json({ id: "d-1", message: { id: "m-d" } }),
    );
    expect(await gmail.createDraft(ctx, mail)).toEqual({ providerDraftId: "d-1" });
    expect(calls[0]!.body).toEqual({ message: { raw: expect.any(String) } });
    expect(await gmail.sendDraft(ctx, "d-1")).toEqual({ providerMessageId: "m-sent", providerThreadId: "t-new" });
    expect(calls[1]!.body).toEqual({ id: "d-1" });
  });

  it("reports a deleted draft as not-found", async () => {
    const { gmail } = make(() => json({ error: {} }, 404));
    await expect(gmail.sendDraft(ctx, "gone")).rejects.toMatchObject({ code: "not-found" });
    await expect(gmail.sendDraft(ctx, "gone")).rejects.toBeInstanceOf(ProviderError);
  });

  it("starts and stops push notifications", async () => {
    const { gmail, calls } = make((url) => (url.pathname.endsWith("/watch") ? json({ historyId: "77", expiration: "1798500000000" }) : json({})));
    expect(await gmail.watch(ctx, { kind: "pubsub", topicName: "projects/p/topics/gmail" })).toEqual({ expiresAt: new Date(1798500000000) });
    expect(calls[0]!.body).toMatchObject({ topicName: "projects/p/topics/gmail" });
    await gmail.stopWatch(ctx);
    expect(calls[1]!.url.pathname).toBe("/gmail/v1/users/me/stop");
  });
});
