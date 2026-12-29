import { createHash } from "node:crypto";
import { providerFetch } from "../http";
import { buildRawMessage } from "../mime";
import { ProviderError, type MailAction, type MailProvider, type ProviderContext, type SentMessage, type TokenSet } from "../types";
import { extractBody, toMessageMeta, type GmailMessage } from "./parse";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

export const GMAIL_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.events.owned",
] as const;
const REQUIRED_SCOPES = ["https://www.googleapis.com/auth/gmail.modify"] as const;

/**
 * Thread metadata and MIME structure without body data (partial response). Four levels
 * of parts covers mixed > alternative > related > leaf, the deepest common layout.
 */
const PART = "mimeType,filename,headers,body/size,body/attachmentId";
const nest = (depth: number): string => (depth === 0 ? PART : `${PART},parts(${nest(depth - 1)})`);
export const THREAD_FIELDS = `messages(id,threadId,labelIds,snippet,internalDate,payload(${nest(4)}))`;

/** History pages read per poll; a mailbox further behind than this resyncs instead. */
const MAX_HISTORY_PAGES = 20;

interface HistoryMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
}
interface HistoryRecord {
  messages?: HistoryMessage[];
  messagesAdded?: { message: HistoryMessage }[];
  messagesDeleted?: { message: HistoryMessage }[];
  labelsAdded?: { message: HistoryMessage }[];
  labelsRemoved?: { message: HistoryMessage }[];
}

/** Label changes for a set of actions on one thread (design §4, action mapping). */
export function labelChanges(actions: MailAction[]) {
  const add = new Set<string>();
  const remove = new Set<string>();
  const set = (label: string, on: boolean) => {
    (on ? add : remove).add(label);
    (on ? remove : add).delete(label);
  };
  for (const a of actions) {
    switch (a.kind) {
      case "archive":
        set("INBOX", false);
        break;
      case "unarchive":
        set("INBOX", true);
        break;
      case "spam":
        set("SPAM", true);
        set("INBOX", false);
        break;
      case "not-spam":
        set("SPAM", false);
        set("INBOX", true);
        break;
      case "read":
        set("UNREAD", !a.value);
        break;
      case "star":
        set("STARRED", a.value);
        break;
    }
  }
  return { addLabelIds: [...add], removeLabelIds: [...remove] };
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
}

export interface GmailProviderOptions {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  /** Parallel requests when reading several messages' bodies. */
  concurrency?: number;
}

/** Runs `fn` over items with at most `limit` in flight, keeping order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/** The ID token came straight from Google's token endpoint over TLS, so its claims are read, not re-verified. */
function idTokenClaims(idToken: string | undefined, clientId: string) {
  const payload = idToken?.split(".")[1];
  if (!payload) throw new ProviderError("invalid-request", "gmail token: no id_token");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
  if (claims.aud !== clientId || !ISSUERS.has(String(claims.iss))) {
    throw new ProviderError("invalid-request", "gmail token: id_token for another client");
  }
  if (typeof claims.sub !== "string" || typeof claims.email !== "string") {
    throw new ProviderError("invalid-request", "gmail token: id_token without sub or email");
  }
  return { sub: claims.sub, email: claims.email.toLowerCase(), name: typeof claims.name === "string" ? claims.name : undefined };
}

export function createGmailProvider(options: GmailProviderOptions): MailProvider {
  const doFetch = options.fetch ?? fetch;
  const concurrency = options.concurrency ?? 8;

  async function token(label: string, params: Record<string, string>): Promise<TokenResponse> {
    const res = await providerFetch(doFetch, label, TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ client_id: options.clientId, client_secret: options.clientSecret, ...params }),
    });
    return (await res.json()) as TokenResponse;
  }

  const toTokenSet = (t: TokenResponse, previousRefresh?: string): TokenSet => {
    const refreshToken = t.refresh_token ?? previousRefresh;
    if (!refreshToken) throw new ProviderError("invalid-request", "gmail token: no refresh token");
    return {
      accessToken: t.access_token,
      refreshToken,
      expiresAt: new Date(Date.now() + t.expires_in * 1000),
      scopes: (t.scope ?? "").split(/\s+/).filter(Boolean),
    };
  };

  async function api<T>(
    ctx: ProviderContext,
    label: string,
    path: string,
    query: Record<string, string> = {},
    body?: unknown,
  ): Promise<T> {
    const url = new URL(`${API}${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const res = await providerFetch(doFetch, `gmail ${label}`, url.toString(), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${await ctx.getAccessToken()}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctx.signal,
    });
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  const sent = (m: { id: string; threadId: string }): SentMessage => ({ providerMessageId: m.id, providerThreadId: m.threadId });

  return {
    provider: "gmail",
    scopes: GMAIL_SCOPES,
    requiredScopes: REQUIRED_SCOPES,

    authorizeUrl({ state, codeChallenge, redirectUri, loginHint }) {
      const url = new URL(AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: GMAIL_SCOPES.join(" "),
        // A refresh token, every time: background sync needs one.
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        ...(loginHint ? { login_hint: loginHint } : {}),
      }).toString();
      return url.toString();
    },

    async exchangeCode({ code, codeVerifier, redirectUri }) {
      const t = await token("gmail token", {
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      });
      const claims = idTokenClaims(t.id_token, options.clientId);
      return {
        tokens: toTokenSet(t),
        profile: { providerAccountId: claims.sub, email: claims.email, name: claims.name },
      };
    },

    async refresh(refreshToken) {
      return toTokenSet(await token("gmail refresh", { grant_type: "refresh_token", refresh_token: refreshToken }), refreshToken);
    },

    async revoke(tokenToRevoke) {
      try {
        await providerFetch(doFetch, "gmail revoke", REVOKE_URL, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: tokenToRevoke }),
        });
      } catch (error) {
        // Already revoked or expired: the goal is reached.
        if (error instanceof ProviderError && (error.code === "invalid-request" || error.code === "auth-revoked")) return;
        throw error;
      }
    },

    async listThreadIds(ctx, { since, pageToken, pageSize }) {
      const res = await api<{ threads?: { id: string }[]; nextPageToken?: string; resultSizeEstimate?: number }>(
        ctx,
        "threads.list",
        "/threads",
        {
          q: `after:${Math.floor(since.getTime() / 1000)} -in:chats`,
          maxResults: String(pageSize),
          ...(pageToken ? { pageToken } : {}),
        },
      );
      return {
        items: (res.threads ?? []).map((t) => t.id),
        nextPageToken: res.nextPageToken,
        estimatedTotal: res.resultSizeEstimate,
      };
    },

    async getThread(ctx, providerThreadId) {
      const res = await api<{ messages?: GmailMessage[] }>(ctx, "threads.get", `/threads/${encodeURIComponent(providerThreadId)}`, {
        format: "full",
        fields: THREAD_FIELDS,
      });
      return (res.messages ?? []).map(toMessageMeta).sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    },

    async getBodies(ctx, ids) {
      return mapLimit(ids, concurrency, async (id) => {
        const message = await api<GmailMessage>(ctx, "messages.get", `/messages/${encodeURIComponent(id)}`, { format: "full" });
        return { providerMessageId: id, ...extractBody(message.payload) };
      });
    },

    async currentCursor(ctx) {
      const profile = await api<{ historyId: string }>(ctx, "getProfile", "/profile");
      return profile.historyId;
    },

    async search(ctx, text, limit) {
      const res = await api<{ threads?: { id: string }[] }>(ctx, "threads.list", "/threads", {
        q: text,
        maxResults: String(limit),
      });
      return (res.threads ?? []).map((t) => t.id);
    },

    async getChanges(ctx, cursor) {
      const threads = new Set<string>();
      let pageToken: string | undefined;
      let nextCursor = cursor;
      try {
        for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
          const res = await api<{ history?: HistoryRecord[]; historyId?: string; nextPageToken?: string }>(ctx, "history.list", "/history", {
            startHistoryId: cursor,
            maxResults: "500",
            ...(pageToken ? { pageToken } : {}),
          });
          for (const record of res.history ?? []) {
            const touched = [
              ...(record.messages ?? []),
              ...[record.messagesAdded, record.messagesDeleted, record.labelsAdded, record.labelsRemoved].flatMap(
                (list) => list?.map((x) => x.message) ?? [],
              ),
            ];
            // Chat messages live in Gmail too; the first sync skips them, and so does this.
            for (const m of touched) if (!m.labelIds?.includes("CHAT")) threads.add(m.threadId);
          }
          if (res.historyId) nextCursor = res.historyId;
          pageToken = res.nextPageToken;
          if (!pageToken) return { kind: "changes", providerThreadIds: [...threads], nextCursor };
        }
      } catch (error) {
        if (error instanceof ProviderError && (error.code === "not-found" || error.code === "cursor-expired")) {
          return { kind: "resync-required" };
        }
        throw error;
      }
      // Too far behind to catch up change by change.
      return { kind: "resync-required" };
    },

    async watch(ctx, target) {
      if (target.kind !== "pubsub") throw new ProviderError("invalid-request", "gmail watch: needs a Pub/Sub topic");
      // One watch per mailbox: calling again renews it.
      const res = await api<{ historyId: string; expiration: string }>(ctx, "watch", "/watch", {}, {
        topicName: target.topicName,
        labelFilterBehavior: "INCLUDE",
        labelIds: ["INBOX", "SPAM", "UNREAD", "STARRED", "SENT"],
      });
      return { expiresAt: new Date(Number(res.expiration)) };
    },

    async stopWatch(ctx) {
      await api(ctx, "stop", "/stop", {}, {});
    },

    async applyActions(ctx, providerThreadId, actions) {
      const changes = labelChanges(actions);
      if (changes.addLabelIds.length + changes.removeLabelIds.length === 0) return;
      await api(ctx, "threads.modify", `/threads/${encodeURIComponent(providerThreadId)}/modify`, {}, changes);
    },

    async send(ctx, mail) {
      const res = await api<{ id: string; threadId: string }>(ctx, "messages.send", "/messages/send", {}, {
        raw: buildRawMessage(mail),
        ...(mail.reply ? { threadId: mail.reply.providerThreadId } : {}),
      });
      return sent(res);
    },

    async createDraft(ctx, mail) {
      const res = await api<{ id: string }>(ctx, "drafts.create", "/drafts", {}, {
        message: { raw: buildRawMessage(mail), ...(mail.reply ? { threadId: mail.reply.providerThreadId } : {}) },
      });
      return { providerDraftId: res.id };
    },

    async sendDraft(ctx, providerDraftId) {
      const res = await api<{ id: string; threadId: string }>(ctx, "drafts.send", "/drafts/send", {}, { id: providerDraftId });
      return sent(res);
    },
  };
}

/** PKCE S256 challenge for a verifier. */
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
