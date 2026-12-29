import { schema } from "@clearbox/db";
import {
  aiProgress,
  decryptMailboxTokens,
  forgetAiProgress,
  forgetBodies,
  mailboxContext,
  pushProviders,
  startWatch,
  syncWindowDays,
  tokenColumns,
  type MailboxRow,
  type SyncQueue,
} from "@clearbox/mail";
import { ProviderError, pkceChallenge, type MailProvider, type MailboxProfile, type TokenSet } from "@clearbox/providers";
import { ACCOUNT_COLORS, type Account, type Provider } from "@clearbox/shared";
import { randomToken, safeEqual } from "@clearbox/shared/crypto";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { auditUserRef } from "../auth/users";
import { pushSettings } from "../config";
import type { MailProviders } from "../mail/providers";
import { HttpError } from "../plugins/errors";
import { requireSession } from "../plugins/session";

const STATE_TTL_SECONDS = 600;
/** "Sync now" re-reads threads changed since a day before the last sync, to cover clock skew and slow labels. */
const RECENT_OVERLAP_MS = 24 * 60 * 60 * 1000;

/** Where the user started, so the callback returns them there. */
const RETURN_TO = ["/onboarding", "/settings"] as const;
type ReturnTo = (typeof RETURN_TO)[number];

interface PendingConnect {
  provider: Provider;
  codeVerifier: string;
  userId: string;
  returnTo: ReturnTo;
  /** Set by Reconnect: the callback must come back with this same account. */
  mailboxId?: string;
}

const ConnectBody = z.object({
  provider: z.enum(["gmail", "outlook"]),
  returnTo: z.enum(RETURN_TO).default("/onboarding"),
});
const ReconnectBody = z.object({ returnTo: z.enum(RETURN_TO).default("/settings") });
const IdParams = z.object({ id: z.uuid() });
const PatchBody = z
  .object({
    displayName: z.string().trim().min(1).max(40).optional(),
    color: z.enum(ACCOUNT_COLORS).optional(),
  })
  .refine((b) => b.displayName !== undefined || b.color !== undefined, "Nothing to change");
const CallbackQuery = z.object({
  code: z.string().max(4096).optional(),
  state: z.string().max(128).optional(),
  error: z.string().max(256).optional(),
});

/** The mailbox as the web app's Account. Tokens and cursors never leave the server. */
export function toAccount(m: MailboxRow): Account {
  return {
    id: m.id,
    provider: m.provider,
    email: m.email,
    displayName: m.displayName,
    color: (ACCOUNT_COLORS as readonly string[]).includes(m.color) ? (m.color as Account["color"]) : "blue",
    syncState: m.syncState,
    lastSyncedAt: m.lastSyncedAt?.toISOString() ?? null,
    errorMessage: m.syncError ?? undefined,
    connectedAt: m.connectedAt.toISOString(),
    syncProgress: m.syncProgress ?? null,
  };
}

/** "Sorting with AI: 120 of 1,840", shown on a synced account while its backlog is classified. */
export function sortingProgress(p: { done: number; total: number }) {
  const n = (v: number) => v.toLocaleString("en-US");
  return { percent: Math.floor((p.done / p.total) * 100), label: `Sorting with AI: ${n(p.done)} of ${n(p.total)}` };
}

/** "Gmail" for a personal address, otherwise the organization's name from the domain ("acme.com" → "Acme"). */
export function defaultDisplayName(email: string): string {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return "Gmail";
  const label = domain.split(".")[0] ?? "";
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Mail";
}

export async function mailboxRoutes(
  app: FastifyInstance,
  opts: { providers: MailProviders; syncQueue: SyncQueue },
) {
  const { config, db, redis } = app.deps;
  const { syncQueue } = opts;
  const redirectUri = (provider: Provider) =>
    `${config.apiOrigin}/v1/mailboxes/oauth/${provider === "gmail" ? "google" : "microsoft"}/callback`;
  const stateCookieOptions = {
    path: "/v1/mailboxes/oauth",
    httpOnly: true,
    secure: config.cookies.secure,
    sameSite: "lax" as const,
    maxAge: STATE_TTL_SECONDS,
  };
  const limits = { rateLimit: { max: 20, timeWindow: "1 minute" } };

  const providerFor = (provider: Provider): MailProvider => {
    const p = opts.providers[provider];
    if (!p) throw new HttpError(404, "provider_not_configured", "Connecting this kind of mailbox isn't set up yet.");
    return p;
  };

  async function ownedMailbox(request: FastifyRequest): Promise<MailboxRow> {
    const { id } = IdParams.parse(request.params);
    const [mailbox] = await db
      .select()
      .from(schema.mailboxes)
      .where(and(eq(schema.mailboxes.id, id), eq(schema.mailboxes.userId, request.session!.userId)));
    if (!mailbox) throw new HttpError(404, "not_found", "That mailbox isn't connected.");
    return mailbox;
  }

  /** Stores the pending connect, binds its state to this browser and returns the consent URL. */
  async function begin(reply: FastifyReply, provider: MailProvider, pending: Omit<PendingConnect, "codeVerifier">, loginHint?: string) {
    const state = randomToken(32);
    const codeVerifier = randomToken(48);
    await redis.set(`oauth:mailbox:${state}`, JSON.stringify({ ...pending, codeVerifier }), "EX", STATE_TTL_SECONDS);
    reply.setCookie(config.cookies.oauthState, state, stateCookieOptions);
    return provider.authorizeUrl({
      state,
      codeChallenge: pkceChallenge(codeVerifier),
      redirectUri: redirectUri(provider.provider),
      loginHint,
    });
  }

  /**
   * A first sync reads the whole window. Later ones (Sync now, Reconnect) read what changed
   * since the history cursor, which falls back to re-reading the window if it's too old.
   */
  async function startSync(mailbox: MailboxRow, kind: "initial" | "recent", now = new Date()) {
    if (kind === "recent" && mailbox.lastSyncedAt && mailbox.historyCursor) {
      await syncQueue.enqueue({ mailboxId: mailbox.id, kind: "changes", since: "", processed: 0 });
      return;
    }
    const since =
      kind === "recent" && mailbox.lastSyncedAt
        ? new Date(mailbox.lastSyncedAt.getTime() - RECENT_OVERLAP_MS)
        : new Date(now.getTime() - (await syncWindowDays(db, mailbox.userId, config.initialSyncDays)) * 86_400_000);
    await syncQueue.enqueue({ mailboxId: mailbox.id, kind: mailbox.lastSyncedAt ? kind : "initial", since: since.toISOString(), processed: 0 });
  }

  const push = pushSettings(config);
  const pushOn = (provider: Provider) => pushProviders(push).includes(provider);

  /** With push set up, the provider tells Clearbox about changes. Best effort: the poll covers any gap. */
  async function watchMailbox(request: FastifyRequest, mailbox: MailboxRow) {
    if (!pushOn(mailbox.provider)) return;
    const syncDeps = { db, redis, providers: opts.providers, tokenKeys: config.tokenKeys, contentKeys: config.contentKeys };
    try {
      await startWatch(syncDeps, mailbox.id, push);
    } catch (error) {
      request.log.warn({ code: error instanceof ProviderError ? error.code : "unknown", mailboxId: mailbox.id, provider: mailbox.provider }, "watch failed");
    }
  }

  app.get("/mailboxes", { preHandler: requireSession }, async (request) => {
    const rows = await db
      .select()
      .from(schema.mailboxes)
      .where(eq(schema.mailboxes.userId, request.session!.userId))
      .orderBy(schema.mailboxes.connectedAt);
    // Once a first sync is read, its backlog is still being sorted by AI: say how far it got.
    return Promise.all(
      rows.map(async (row) => {
        const account = toAccount(row);
        if (row.syncState !== "synced") return account;
        const sorting = await aiProgress(redis, row.id);
        return sorting ? { ...account, syncProgress: sortingProgress(sorting) } : account;
      }),
    );
  });

  app.post("/mailboxes/connect", { config: limits, preHandler: requireSession }, async (request, reply) => {
    const body = ConnectBody.parse(request.body ?? {});
    const provider = providerFor(body.provider);
    const authorizeUrl = await begin(reply, provider, {
      provider: body.provider,
      userId: request.session!.userId,
      returnTo: body.returnTo,
    });
    return { authorizeUrl };
  });

  app.post("/mailboxes/:id/reconnect", { config: limits, preHandler: requireSession }, async (request, reply) => {
    const mailbox = await ownedMailbox(request);
    const { returnTo } = ReconnectBody.parse(request.body ?? {});
    const provider = providerFor(mailbox.provider);
    const authorizeUrl = await begin(
      reply,
      provider,
      { provider: mailbox.provider, userId: mailbox.userId, returnTo, mailboxId: mailbox.id },
      mailbox.email,
    );
    return { authorizeUrl };
  });

  const callback = (provider: Provider) => async (request: FastifyRequest, reply: FastifyReply) => {
    const query = CallbackQuery.parse(request.query);
    const cookieState = request.cookies[config.cookies.oauthState];
    // GETDEL makes each state single-use; the cookie ties it to the browser that started it.
    const stored =
      query.state && cookieState && safeEqual(cookieState, query.state)
        ? await redis.getdel(`oauth:mailbox:${query.state}`)
        : null;
    const pending = stored ? (JSON.parse(stored) as PendingConnect) : null;
    const returnTo = pending?.returnTo ?? "/onboarding";

    const fail = (code: string) => {
      reply.clearCookie(config.cookies.oauthState, stateCookieOptions);
      return reply.redirect(`${config.webOrigin}${returnTo}?connect_error=${encodeURIComponent(code)}`, 303);
    };

    if (query.error) return fail(query.error === "access_denied" ? "access_denied" : "provider_error");
    if (!query.code || !query.state || !cookieState || !safeEqual(cookieState, query.state)) return fail("state_mismatch");
    if (!pending) return fail("state_expired");
    if (pending.provider !== provider) return fail("state_mismatch");
    // Only the person who started the connect can finish it.
    if (request.session?.userId !== pending.userId) return fail("session_changed");
    const mailProvider = opts.providers[provider];
    if (!mailProvider) return fail("provider_not_configured");

    let tokens: TokenSet;
    let profile: MailboxProfile;
    try {
      ({ tokens, profile } = await mailProvider.exchangeCode({
        code: query.code,
        codeVerifier: pending.codeVerifier,
        redirectUri: redirectUri(provider),
      }));
    } catch (error) {
      if (error instanceof ProviderError) {
        request.log.warn({ code: error.code, provider }, "mailbox connect failed");
        return fail("connect_failed");
      }
      throw error;
    }

    // The consent screen lets people untick scopes. Without mail access there is nothing to sync.
    const missing = mailProvider.requiredScopes.filter((s) => !tokens.scopes.includes(s));
    if (missing.length > 0) {
      await mailProvider.revoke(tokens.refreshToken).catch(() => {});
      return fail("missing_scope");
    }

    const mailbox = await saveConnection(pending, provider, tokens, profile, request.id);
    if (!mailbox) {
      await mailProvider.revoke(tokens.refreshToken).catch(() => {});
      return fail("wrong_account");
    }
    await startSync(mailbox, pending.mailboxId ? "recent" : "initial");
    await watchMailbox(request, mailbox);
    reply.clearCookie(config.cookies.oauthState, stateCookieOptions);
    return reply.redirect(`${config.webOrigin}${returnTo}?mailbox=${mailbox.id}`, 303);
  };

  /** Creates the mailbox, or refreshes the tokens of one already connected. Null if Reconnect came back as another account. */
  async function saveConnection(
    pending: PendingConnect,
    provider: Provider,
    tokens: TokenSet,
    profile: MailboxProfile,
    requestId: string,
  ): Promise<MailboxRow | null> {
    return db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(schema.mailboxes)
        .where(
          and(
            eq(schema.mailboxes.userId, pending.userId),
            eq(schema.mailboxes.provider, provider),
            eq(schema.mailboxes.providerAccountId, profile.providerAccountId),
          ),
        );
      if (pending.mailboxId && existing?.id !== pending.mailboxId) return null;

      const syncing = { syncState: "syncing" as const, syncError: null, syncProgress: { percent: 0, label: "Starting" } };
      if (existing) {
        const [updated] = await tx
          .update(schema.mailboxes)
          .set({ ...tokenColumns(config.tokenKeys, existing.id, tokens), ...syncing, email: profile.email })
          .where(eq(schema.mailboxes.id, existing.id))
          .returning();
        return updated!;
      }

      const used = await tx
        .select({ color: schema.mailboxes.color })
        .from(schema.mailboxes)
        .where(eq(schema.mailboxes.userId, pending.userId));
      const color = ACCOUNT_COLORS.find((c) => !used.some((u) => u.color === c)) ?? ACCOUNT_COLORS[used.length % ACCOUNT_COLORS.length]!;
      const id = uuidv7();
      const [created] = await tx
        .insert(schema.mailboxes)
        .values({
          id,
          userId: pending.userId,
          provider,
          providerAccountId: profile.providerAccountId,
          email: profile.email,
          displayName: defaultDisplayName(profile.email),
          color,
          ...syncing,
          ...tokenColumns(config.tokenKeys, id, tokens),
        })
        .returning();
      await tx.insert(schema.auditLog).values({
        userRef: auditUserRef(config.auditHmacKey, pending.userId),
        action: "mailbox.connect",
        mailboxProvider: provider,
        requestId,
      });
      return created!;
    });
  }

  // Provider redirects, verified by the state cookie and the session that started them.
  app.get("/mailboxes/oauth/google/callback", { config: limits }, callback("gmail"));
  app.get("/mailboxes/oauth/microsoft/callback", { config: limits }, callback("outlook"));

  app.post("/mailboxes/:id/sync", { config: limits, preHandler: requireSession }, async (request, reply) => {
    const mailbox = await ownedMailbox(request);
    if (mailbox.syncState === "disconnected") {
      throw new HttpError(409, "reconnect_required", "Reconnect this mailbox before syncing it.");
    }
    await db
      .update(schema.mailboxes)
      .set({ syncState: "syncing", syncError: null })
      .where(eq(schema.mailboxes.id, mailbox.id));
    await startSync(mailbox, "recent");
    return reply.status(202).send(toAccount({ ...mailbox, syncState: "syncing", syncError: null }));
  });

  app.patch("/mailboxes/:id", { preHandler: requireSession }, async (request) => {
    const mailbox = await ownedMailbox(request);
    const patch = PatchBody.parse(request.body);
    const [updated] = await db.update(schema.mailboxes).set(patch).where(eq(schema.mailboxes.id, mailbox.id)).returning();
    return toAccount(updated!);
  });

  app.delete("/mailboxes/:id", { preHandler: requireSession }, async (request, reply) => {
    const mailbox = await ownedMailbox(request);
    const provider = opts.providers[mailbox.provider];
    // Revoke first, so access ends even if something below fails. Best effort: it may already be revoked.
    if (provider) {
      if (pushOn(mailbox.provider) && mailbox.syncState !== "disconnected") {
        try {
          await provider.stopWatch(mailboxContext({ db, tokenKeys: config.tokenKeys, provider }, mailbox), mailbox.watchId ?? undefined);
        } catch (error) {
          request.log.warn({ code: error instanceof ProviderError ? error.code : "unknown", provider: mailbox.provider }, "watch stop failed");
        }
      }
      try {
        await provider.revoke(decryptMailboxTokens(config.tokenKeys, mailbox).refreshToken);
      } catch (error) {
        request.log.warn({ code: error instanceof ProviderError ? error.code : "unknown" }, "token revoke failed");
      }
    }
    const messageIds = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .innerJoin(schema.threads, eq(schema.messages.threadId, schema.threads.id))
      .where(eq(schema.threads.mailboxId, mailbox.id));
    await db.transaction(async (tx) => {
      // Threads, messages, classifications and the rest go with it by cascade.
      await tx.delete(schema.mailboxes).where(eq(schema.mailboxes.id, mailbox.id));
      await tx.insert(schema.auditLog).values({
        userRef: auditUserRef(config.auditHmacKey, mailbox.userId),
        action: "mailbox.disconnect",
        mailboxProvider: mailbox.provider,
        requestId: request.id,
      });
    });
    await forgetBodies(redis, messageIds.map((m) => m.id));
    await forgetAiProgress(redis, mailbox.id);
    return reply.status(204).send();
  });
}
