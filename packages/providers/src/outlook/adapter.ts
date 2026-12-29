import { parseAddressList } from "../gmail/parse";
import { providerFetch } from "../http";
import {
  ProviderError,
  type Address,
  type Invitation,
  type InvitationDetails,
  type InvitationRsvp,
  type MailAction,
  type MailProvider,
  type OutgoingMime,
  type ProviderContext,
  type TokenSet,
} from "../types";
import { mapLimit } from "../util";
import {
  ATTACHMENT_EXPAND,
  MESSAGE_SELECT,
  WELL_KNOWN_FOLDERS,
  toMessageMeta,
  type GraphMessage,
  type WellKnownFolder,
} from "./parse";

export const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_SCOPE_PREFIX = "https://graph.microsoft.com/";

/** The frozen Microsoft scopes (design §4). Sign-in uses the same app registration. */
export const OUTLOOK_SCOPES = ["offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"] as const;
const REQUIRED_SCOPES = ["Mail.ReadWrite", "Mail.Send"] as const;

/**
 * Ids that survive moves between folders and the send of a draft, so a thread's messages
 * keep their ids when Done moves them to Archive (design §4).
 */
const IMMUTABLE_IDS = 'IdType="ImmutableId"';

interface GraphRecipient {
  emailAddress?: { name?: string; address?: string };
}
interface GraphDateTime {
  dateTime: string;
  timeZone?: string;
}
/** An event on the owner's calendar, as far as Clearbox reads it. Times come back in UTC by default. */
interface GraphEvent {
  id: string;
  iCalUId?: string;
  subject?: string;
  start: GraphDateTime;
  end: GraphDateTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  location?: { displayName?: string };
  onlineMeeting?: { joinUrl?: string } | null;
  organizer?: GraphRecipient;
  attendees?: GraphRecipient[];
  responseStatus?: { response?: string };
}
interface GraphEventMessage {
  meetingMessageType?: string;
  from?: GraphRecipient;
  event?: GraphEvent | null;
}

const GRAPH_RSVP: Record<string, InvitationRsvp> = {
  accepted: "accepted",
  organizer: "accepted",
  tentativelyAccepted: "tentative",
  declined: "declined",
};
const RSVP_ACTION: Record<Exclude<InvitationRsvp, "needs_action">, string> = {
  accepted: "accept",
  tentative: "tentativelyAccept",
  declined: "decline",
};

const person = (r: GraphRecipient | undefined): Address | null =>
  r?.emailAddress?.address
    ? { email: r.emailAddress.address.toLowerCase(), ...(r.emailAddress.name ? { name: r.emailAddress.name } : {}) }
    : null;

/** Graph writes "2026-12-30T10:00:00.0000000" in UTC; an all-day event keeps its date at midnight UTC. */
function fromGraphTime(t: GraphDateTime, allDay: boolean): Date {
  if (allDay) return new Date(`${t.dateTime.slice(0, 10)}T00:00:00Z`);
  const trimmed = t.dateTime.replace(/(\.\d{3})\d+/, "$1");
  return new Date(/(Z|[+-]\d{2}:\d{2})$/.test(trimmed) ? trimmed : `${trimmed}Z`);
}

/** A time for Graph, in UTC without a zone suffix. */
const toGraphTime = (d: Date, allDay: boolean): GraphDateTime => ({
  dateTime: allDay ? `${d.toISOString().slice(0, 10)}T00:00:00` : d.toISOString().slice(0, 19),
  timeZone: "UTC",
});

function detailsOf(e: GraphEvent, fallbackOrganizer: Address | null): InvitationDetails {
  const allDay = e.isAllDay === true;
  const location = e.location?.displayName?.trim();
  return {
    title: e.subject?.trim() || "(no title)",
    start: fromGraphTime(e.start, allDay),
    end: fromGraphTime(e.end, allDay),
    allDay,
    ...(location ? { location } : {}),
    ...(e.onlineMeeting?.joinUrl ? { joinUrl: e.onlineMeeting.joinUrl } : {}),
    organizer: person(e.organizer) ?? fallbackOrganizer ?? { email: "" },
    attendees: (e.attendees ?? []).flatMap((a) => person(a) ?? []),
  };
}

/** Folders whose changes sync follows. Drafts stay out, as they do on Gmail. */
const TRACKED_FOLDERS: readonly WellKnownFolder[] = ["inbox", "archive", "junkemail", "sentitems", "deleteditems"];
/** Delta pages read per folder per poll; a mailbox further behind than this resyncs instead. */
const MAX_DELTA_PAGES = 20;
const DELTA_PAGE_SIZE = 200;
/** A conversation longer than this many pages of 50 is read only that far. */
const MAX_THREAD_PAGES = 4;
/** Graph allows 10,080 minutes for mail subscriptions; an hour less leaves room for clock skew. */
const SUBSCRIPTION_MINUTES = 10_080 - 60;

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
}

interface Collection<T> {
  value?: T[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
  "@odata.count"?: number;
}

type DeltaItem = { id: string; conversationId?: string; "@removed"?: unknown };

/** history_cursor for Outlook: one delta link per tracked folder. */
interface DeltaCursor {
  v: 1;
  links: Partial<Record<WellKnownFolder, string>>;
}

export interface OutlookProviderOptions {
  clientId: string;
  clientSecret: string;
  /** "common" for work and personal accounts, or one tenant id. */
  tenant: string;
  fetch?: typeof fetch;
  concurrency?: number;
  now?: () => Date;
}

/**
 * Graph reports granted scopes in full ("https://graph.microsoft.com/Mail.ReadWrite"),
 * sometimes URL-encoded and in other casing. Back to the names Clearbox asks for.
 */
export function normalizeScopes(scope: string | undefined): string[] {
  let raw = scope ?? "";
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Not encoded.
  }
  const known = new Map(OUTLOOK_SCOPES.map((s) => [s.toLowerCase(), s as string]));
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => (s.toLowerCase().startsWith(GRAPH_SCOPE_PREFIX) ? s.slice(GRAPH_SCOPE_PREFIX.length) : s))
    .map((s) => known.get(s.toLowerCase()) ?? s);
}

/** An OData string literal: quotes doubled. */
const odataString = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** Where each set of actions leaves a message, by the folder it is in now (design §4, action mapping). */
export function moveTarget(actions: MailAction[], folder: WellKnownFolder | undefined): WellKnownFolder | undefined {
  // Sent mail and drafts stay where they are; trash is only left by the user's own hand.
  if (folder === "sentitems" || folder === "drafts" || folder === "deleteditems") return undefined;
  let target: WellKnownFolder | undefined;
  let at = folder;
  for (const a of actions) {
    switch (a.kind) {
      case "archive":
        if (at === "inbox") target = at = "archive";
        break;
      case "unarchive":
        if (at !== "inbox" && at !== "junkemail") target = at = "inbox";
        break;
      case "spam":
        if (at !== "junkemail") target = at = "junkemail";
        break;
      case "not-spam":
        if (at === "junkemail") target = at = "inbox";
        break;
    }
  }
  return target === folder ? undefined : target;
}

const recipients = (list: string[]) =>
  list.flatMap((value) => {
    const parsed = parseAddressList(value)[0];
    return parsed ? [{ emailAddress: parsed.name ? { name: parsed.name, address: parsed.email } : { address: parsed.email } }] : [];
  });

export function createOutlookProvider(options: OutlookProviderOptions): MailProvider {
  const doFetch = options.fetch ?? fetch;
  const concurrency = options.concurrency ?? 6;
  const now = options.now ?? (() => new Date());
  const authority = `https://login.microsoftonline.com/${encodeURIComponent(options.tenant)}/oauth2/v2.0`;
  /** Well-known folder ids per mailbox. With immutable ids they never change. */
  const folderCache = new Map<string, Promise<Map<string, WellKnownFolder>>>();

  async function token(label: string, params: Record<string, string>): Promise<TokenResponse> {
    const res = await providerFetch(doFetch, label, `${authority}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        scope: OUTLOOK_SCOPES.join(" "),
        ...params,
      }),
    });
    return (await res.json()) as TokenResponse;
  }

  const toTokenSet = (t: TokenResponse, previousRefresh?: string): TokenSet => {
    // Microsoft rotates refresh tokens: keep the new one whenever it comes.
    const refreshToken = t.refresh_token ?? previousRefresh;
    if (!refreshToken) throw new ProviderError("invalid-request", "outlook token: no refresh token");
    return {
      accessToken: t.access_token,
      refreshToken,
      expiresAt: new Date(Date.now() + t.expires_in * 1000),
      // `scope` is optional in Microsoft's token response. Consent there is all or nothing,
      // so a grant that doesn't list its scopes has the ones that were asked for.
      scopes: t.scope ? normalizeScopes(t.scope) : [...OUTLOOK_SCOPES],
    };
  };

  /**
   * One Graph call. `target` is a path under v1.0 or a next/delta link Graph returned;
   * a link pointing anywhere else is refused, so the access token only goes to Graph.
   */
  async function api<T>(
    ctx: ProviderContext | { getAccessToken(): Promise<string>; signal?: AbortSignal },
    label: string,
    target: string,
    init: { method?: string; query?: Record<string, string>; body?: unknown; prefer?: string[]; calendar?: boolean } = {},
  ): Promise<T> {
    let url: URL;
    if (target.startsWith("https://")) {
      if (!target.startsWith(`${GRAPH}/`)) throw new ProviderError("invalid-request", `outlook ${label}: link outside Graph`);
      url = new URL(target);
    } else {
      url = new URL(`${GRAPH}${target}`);
    }
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
    const method = init.method ?? (init.body === undefined ? "GET" : "POST");
    const res = await providerFetch(doFetch, `outlook ${label}`, url.toString(), {
      method,
      headers: {
        authorization: `Bearer ${await ctx.getAccessToken()}`,
        accept: "application/json",
        prefer: [IMMUTABLE_IDS, ...(init.prefer ?? [])].join(", "),
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: ctx.signal,
    }, { forbiddenIsNotRevoked: init.calendar === true });
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  function folders(ctx: ProviderContext): Promise<Map<string, WellKnownFolder>> {
    let cached = folderCache.get(ctx.mailboxId);
    if (!cached) {
      cached = (async () => {
        const map = new Map<string, WellKnownFolder>();
        await Promise.all(
          WELL_KNOWN_FOLDERS.map(async (name) => {
            try {
              const f = await api<{ id: string }>(ctx, "mailFolders.get", `/me/mailFolders/${name}`, { query: { $select: "id" } });
              map.set(f.id, name);
            } catch (error) {
              // Not every mailbox has an Archive folder.
              if (!(error instanceof ProviderError && error.code === "not-found")) throw error;
            }
          }),
        );
        return map;
      })();
      folderCache.set(ctx.mailboxId, cached);
      cached.catch(() => folderCache.delete(ctx.mailboxId));
    }
    return cached;
  }

  /** Every message of a conversation, drafts left out. */
  async function conversation(ctx: ProviderContext, conversationId: string, select = MESSAGE_SELECT, expand = true) {
    const out: GraphMessage[] = [];
    let next: string | undefined = "/me/messages";
    let query: Record<string, string> | undefined = {
      // Graph refuses $orderby with this filter ("InefficientFilter"); sorting happens here.
      $filter: `conversationId eq ${odataString(conversationId)}`,
      $select: select,
      $top: "50",
      ...(expand ? { $expand: ATTACHMENT_EXPAND } : {}),
    };
    for (let page = 0; next && page < MAX_THREAD_PAGES; page++) {
      const res: Collection<GraphMessage> = await api<Collection<GraphMessage>>(ctx, "messages.list", next, { query });
      out.push(...(res.value ?? []));
      next = res["@odata.nextLink"];
      query = undefined;
    }
    return out.filter((m) => !m.isDraft);
  }

  /** Follows a delta round to its end; returns the delta link for the next round. */
  async function drainDelta(ctx: ProviderContext, first: string, query: Record<string, string> | undefined, onItem: (item: DeltaItem) => void) {
    let next: string | undefined = first;
    for (let page = 0; page < MAX_DELTA_PAGES; page++) {
      const res: Collection<DeltaItem> = await api<Collection<DeltaItem>>(ctx, "messages.delta", next!, {
        query,
        prefer: [`odata.maxpagesize=${DELTA_PAGE_SIZE}`],
      });
      for (const item of res.value ?? []) onItem(item);
      if (res["@odata.deltaLink"]) return res["@odata.deltaLink"];
      next = res["@odata.nextLink"];
      query = undefined;
      if (!next) break;
    }
    // Too far behind to catch up change by change.
    throw new ProviderError("cursor-expired", "outlook messages.delta: too many pages");
  }

  async function findOriginal(ctx: ProviderContext, reply: NonNullable<OutgoingMime["reply"]>): Promise<string | undefined> {
    if (reply.inReplyTo) {
      const res = await api<Collection<GraphMessage>>(ctx, "messages.list", "/me/messages", {
        query: {
          $filter: `internetMessageId eq ${odataString(`<${reply.inReplyTo}>`)}`,
          $select: "id,conversationId,isDraft",
          $top: "5",
        },
      });
      const found = (res.value ?? []).filter((m) => !m.isDraft);
      const match = found.find((m) => m.conversationId === reply.providerThreadId) ?? found[0];
      if (match) return match.id;
    }
    // No Message-ID to go by: answer the newest message of the conversation.
    const messages = await conversation(ctx, reply.providerThreadId, "id,receivedDateTime,isDraft", false);
    return messages.sort((a, b) => Date.parse(b.receivedDateTime ?? "") - Date.parse(a.receivedDateTime ?? ""))[0]?.id;
  }

  async function createDraft(ctx: ProviderContext, mail: OutgoingMime) {
    const message = {
      subject: mail.subject,
      body: { contentType: "text", content: mail.text },
      toRecipients: recipients(mail.to),
      ccRecipients: recipients(mail.cc),
    };
    const original = mail.reply ? await findOriginal(ctx, mail.reply) : undefined;
    // createReply keeps the reply in the conversation and sets In-Reply-To and References.
    const draft = original
      ? await api<GraphMessage>(ctx, "messages.createReply", `/me/messages/${encodeURIComponent(original)}/createReply`, {
          body: { message },
        })
      : await api<GraphMessage>(ctx, "messages.create", "/me/messages", { body: message });
    return draft;
  }

  async function sendDraft(ctx: ProviderContext, draftId: string) {
    const path = `/me/messages/${encodeURIComponent(draftId)}`;
    // 404 here means the user deleted the draft: ProviderError("not-found").
    const draft = await api<GraphMessage>(ctx, "messages.get", path, { query: { $select: "id,conversationId,isDraft" } });
    // Sent already (a retry after a lost response): nothing more to do.
    if (draft.isDraft !== false) await api(ctx, "messages.send", `${path}/send`, { method: "POST" });
    return { providerMessageId: draft.id, providerThreadId: draft.conversationId ?? "" };
  }

  return {
    provider: "outlook",
    scopes: OUTLOOK_SCOPES,
    requiredScopes: REQUIRED_SCOPES,

    authorizeUrl({ state, codeChallenge, redirectUri, loginHint }) {
      const url = new URL(`${authority}/authorize`);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        response_type: "code",
        response_mode: "query",
        redirect_uri: redirectUri,
        scope: OUTLOOK_SCOPES.join(" "),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        ...(loginHint ? { login_hint: loginHint } : { prompt: "select_account" }),
      }).toString();
      return url.toString();
    },

    async exchangeCode({ code, codeVerifier, redirectUri }) {
      const t = await token("outlook token", {
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      });
      const tokens = toTokenSet(t);
      // The mailbox identity comes from Graph itself, with the token just issued.
      const me = await api<{ id?: string; mail?: string | null; userPrincipalName?: string | null; displayName?: string | null }>(
        { getAccessToken: async () => tokens.accessToken },
        "me",
        "/me",
        { query: { $select: "id,mail,userPrincipalName,displayName" } },
      );
      const email = [me.mail, me.userPrincipalName].find((v) => v && /^[^\s@]+@[^\s@]+$/.test(v))?.toLowerCase();
      if (!me.id || !email) throw new ProviderError("invalid-request", "outlook me: no id or address");
      return { tokens, profile: { providerAccountId: me.id, email, name: me.displayName ?? undefined } };
    },

    async refresh(refreshToken) {
      return toTokenSet(await token("outlook refresh", { grant_type: "refresh_token", refresh_token: refreshToken }), refreshToken);
    },

    async revoke() {
      // Microsoft has no endpoint that revokes one app's tokens (revokeSignInSessions signs the
      // user out everywhere). Clearbox deletes its copy; the user can remove the app's access
      // in their Microsoft account. Design §4 notes this.
    },

    async listThreadIds(ctx, { since, pageToken, pageSize }) {
      const byId = await folders(ctx);
      const res = await api<Collection<GraphMessage>>(ctx, "messages.list", pageToken ?? "/me/messages", {
        query: pageToken
          ? undefined
          : {
              $filter: `receivedDateTime ge ${since.toISOString()}`,
              $orderby: "receivedDateTime desc",
              $select: "id,conversationId,parentFolderId,isDraft",
              $top: String(pageSize),
              $count: "true",
            },
      });
      const ids = new Set<string>();
      for (const m of res.value ?? []) {
        const folder = m.parentFolderId ? byId.get(m.parentFolderId) : undefined;
        // Like Gmail's listing: no drafts, spam or trash in the first read.
        if (m.isDraft || folder === "junkemail" || folder === "deleteditems" || !m.conversationId) continue;
        ids.add(m.conversationId);
      }
      // A page counts messages, so a conversation may turn up again later; reading it twice is harmless.
      return { items: [...ids], nextPageToken: res["@odata.nextLink"], estimatedTotal: res["@odata.count"] };
    },

    async getThread(ctx, providerThreadId) {
      const [byId, messages] = await Promise.all([folders(ctx), conversation(ctx, providerThreadId)]);
      // Graph answers an unknown conversation with an empty list; Gmail with 404.
      if (messages.length === 0) throw new ProviderError("not-found", "outlook messages.list: empty conversation");
      return messages.map((m) => toMessageMeta(m, byId)).sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    },

    async getBodies(ctx, ids) {
      return mapLimit(ids, concurrency, async (id) => {
        const m = await api<{ body?: { content?: string } }>(ctx, "messages.get", `/me/messages/${encodeURIComponent(id)}`, {
          query: { $select: "body" },
          // Graph converts HTML itself, so nothing from the email is rendered as markup.
          prefer: ['outlook.body-content-type="text"'],
        });
        return { providerMessageId: id, text: (m.body?.content ?? "").replace(/\r\n/g, "\n").trim() };
      });
    },

    async currentCursor(ctx, { since }) {
      const links: DeltaCursor["links"] = {};
      for (const folder of TRACKED_FOLDERS) {
        try {
          // The first round lists what is there already; only its final delta link is kept.
          links[folder] = await drainDelta(
            ctx,
            `/me/mailFolders/${folder}/messages/delta`,
            { $select: "id,conversationId", $filter: `receivedDateTime ge ${since.toISOString()}` },
            () => {},
          );
        } catch (error) {
          if (!(error instanceof ProviderError && error.code === "not-found")) throw error;
        }
      }
      return JSON.stringify({ v: 1, links } satisfies DeltaCursor);
    },

    async search(ctx, text, limit) {
      const terms = text.replace(/["\\]/g, " ").trim();
      if (!terms) return [];
      const res = await api<Collection<GraphMessage>>(ctx, "messages.search", "/me/messages", {
        query: { $search: `"${terms}"`, $select: "conversationId,isDraft", $top: String(Math.min(limit * 2, 250)) },
      });
      const ids = new Set<string>();
      for (const m of res.value ?? []) if (!m.isDraft && m.conversationId) ids.add(m.conversationId);
      return [...ids].slice(0, limit);
    },

    async getChanges(ctx, cursor) {
      let parsed: DeltaCursor;
      try {
        parsed = JSON.parse(cursor) as DeltaCursor;
        if (parsed.v !== 1 || typeof parsed.links !== "object") return { kind: "resync-required" };
      } catch {
        return { kind: "resync-required" };
      }
      const threads = new Set<string>();
      const removed = new Set<string>();
      const seen = new Set<string>();
      const links: DeltaCursor["links"] = {};
      try {
        for (const folder of TRACKED_FOLDERS) {
          const link = parsed.links[folder];
          if (!link) continue;
          links[folder] = await drainDelta(ctx, link, undefined, (item) => {
            if (item["@removed"]) removed.add(item.id);
            else {
              seen.add(item.id);
              if (item.conversationId) threads.add(item.conversationId);
            }
          });
        }
      } catch (error) {
        if (error instanceof ProviderError && (error.code === "cursor-expired" || error.code === "not-found")) {
          return { kind: "resync-required" };
        }
        throw error;
      }
      // A move shows up as removed from one folder and added to another: only the rest are gone.
      const removedMessageIds = [...removed].filter((id) => !seen.has(id));
      return {
        kind: "changes",
        providerThreadIds: [...threads],
        ...(removedMessageIds.length ? { removedMessageIds } : {}),
        nextCursor: JSON.stringify({ v: 1, links } satisfies DeltaCursor),
      };
    },

    async watch(ctx, target, current) {
      if (target.kind !== "webhook") throw new ProviderError("invalid-request", "outlook watch: needs a webhook");
      const expirationDateTime = new Date(now().getTime() + SUBSCRIPTION_MINUTES * 60_000).toISOString();
      if (current?.watchId) {
        try {
          const res = await api<{ id?: string; expirationDateTime: string }>(
            ctx,
            "subscriptions.update",
            `/subscriptions/${encodeURIComponent(current.watchId)}`,
            { method: "PATCH", body: { expirationDateTime } },
          );
          return { watchId: res.id ?? current.watchId, expiresAt: new Date(res.expirationDateTime), renewed: true };
        } catch (error) {
          // Graph dropped it (expired or removed): start a new one.
          if (!(error instanceof ProviderError && error.code === "not-found")) throw error;
        }
      }
      const res = await api<{ id: string; expirationDateTime: string }>(ctx, "subscriptions.create", "/subscriptions", {
        body: {
          changeType: "created,updated,deleted",
          resource: "me/messages",
          notificationUrl: target.notificationUrl,
          lifecycleNotificationUrl: target.lifecycleUrl,
          clientState: target.clientState,
          expirationDateTime,
        },
      });
      return { watchId: res.id, expiresAt: new Date(res.expirationDateTime) };
    },

    async stopWatch(ctx, watchId) {
      if (!watchId) return;
      try {
        await api(ctx, "subscriptions.delete", `/subscriptions/${encodeURIComponent(watchId)}`, { method: "DELETE" });
      } catch (error) {
        if (!(error instanceof ProviderError && error.code === "not-found")) throw error;
      }
    },

    async applyActions(ctx, providerThreadId, actions) {
      if (actions.length === 0) return;
      const [byId, messages] = await Promise.all([
        folders(ctx),
        conversation(ctx, providerThreadId, "id,parentFolderId,isRead,isDraft,flag,receivedDateTime", false),
      ]);
      const read = actions.findLast((a) => a.kind === "read");
      const star = actions.findLast((a) => a.kind === "star");
      // A star flags the newest message; taking it off clears every flag in the conversation.
      const newest = messages.reduce<GraphMessage | undefined>(
        (best, m) => (!best || Date.parse(m.receivedDateTime ?? "") > Date.parse(best.receivedDateTime ?? "") ? m : best),
        undefined,
      );
      await mapLimit(messages, concurrency, async (m) => {
        const path = `/me/messages/${encodeURIComponent(m.id)}`;
        const patch: Record<string, unknown> = {};
        if (read && m.isRead !== read.value) patch.isRead = read.value;
        const flagged = m.flag?.flagStatus === "flagged";
        if (star && star.value && m === newest && !flagged) patch.flag = { flagStatus: "flagged" };
        if (star && !star.value && flagged) patch.flag = { flagStatus: "notFlagged" };
        if (Object.keys(patch).length > 0) await api(ctx, "messages.update", path, { method: "PATCH", body: patch });
        const destination = moveTarget(actions, m.parentFolderId ? byId.get(m.parentFolderId) : undefined);
        if (destination) await api(ctx, "messages.move", `${path}/move`, { body: { destinationId: destination } });
      });
    },

    async send(ctx, mail) {
      // Graph's sendMail returns no ids, so sending goes through a draft.
      const draft = await createDraft(ctx, mail);
      try {
        return await sendDraft(ctx, draft.id);
      } catch (error) {
        // Only a refusal proves nothing went out. After a network error or a 5xx the message may
        // have been sent under this same id, so the draft is left alone rather than risk deleting it.
        if (error instanceof ProviderError && error.code === "invalid-request") {
          await api(ctx, "messages.delete", `/me/messages/${encodeURIComponent(draft.id)}`, { method: "DELETE" }).catch(() => {});
        }
        throw error;
      }
    },

    async createDraft(ctx, mail) {
      const draft = await createDraft(ctx, mail);
      return { providerDraftId: draft.id };
    },

    sendDraft,

    /** An eventMessage, with the event Outlook put on the owner's calendar. */
    async getInvitation(ctx, providerMessageId): Promise<Invitation | null> {
      const m = await api<GraphEventMessage>(ctx, "messages.get", `/me/messages/${encodeURIComponent(providerMessageId)}`, {
        query: { $expand: "microsoft.graph.eventMessage/event" },
      });
      const event = m.event ?? null;
      if (m.meetingMessageType === "meetingCancelled" || (m.meetingMessageType === "meetingRequest" && event?.isCancelled)) {
        return { kind: "cancel", ...(event?.iCalUId ? { icalUid: event.iCalUId } : {}), ...(event ? { details: detailsOf(event, person(m.from)) } : {}) };
      }
      // Responses to the owner's own invitations, and messages that aren't invitations.
      if (m.meetingMessageType !== "meetingRequest" || !event?.iCalUId) return null;
      return {
        kind: "request",
        icalUid: event.iCalUId,
        rsvp: GRAPH_RSVP[event.responseStatus?.response ?? ""] ?? "needs_action",
        providerEventId: event.id,
        ...detailsOf(event, person(m.from)),
      };
    },

    /** accept, tentativelyAccept or decline, with the response sent to the organizer. */
    async rsvp(ctx, { providerEventId }, value) {
      if (!providerEventId) throw new ProviderError("not-found", "outlook events: the invitation isn't on the calendar");
      await api(ctx, `events.${RSVP_ACTION[value]}`, `/me/events/${encodeURIComponent(providerEventId)}/${RSVP_ACTION[value]}`, {
        body: { sendResponse: true },
        calendar: true,
      });
    },

    /** Graph has no documented lookup by iCalendar UID, so `icalUid` isn't used: an invitation is on the calendar already. */
    async addEvent(ctx, e) {
      const end = e.end.getTime() > e.start.getTime() ? e.end : new Date(e.start.getTime() + (e.allDay ? 86_400_000 : 1_800_000));
      const created = await api<{ id: string }>(ctx, "events.create", "/me/events", {
        body: {
          subject: e.title,
          start: toGraphTime(e.start, e.allDay),
          end: toGraphTime(end, e.allDay),
          isAllDay: e.allDay,
          ...(e.location ? { location: { displayName: e.location } } : {}),
        },
        calendar: true,
      });
      return { providerEventId: created.id };
    },
  };
}
