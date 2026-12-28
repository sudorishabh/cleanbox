import { randomToken } from "@clearbox/shared/crypto";
import { safeEqual } from "@clearbox/shared/crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { OidcError, type LoginMethod, type OidcProvider } from "../auth/oidc";
import { createSession } from "../auth/sessions";
import { HttpError } from "../plugins/errors";
import { AccountConflictError, findOrCreateUser, LinkError, linkIdentity } from "../auth/users";
import { requireSession, setSessionCookie } from "../plugins/session";

const STATE_TTL_SECONDS = 600;

interface PendingAuth {
  method: LoginMethod;
  codeVerifier: string;
  nonce: string;
  /** Sign in, or add this provider to the account of `userId` (who started it while signed in). */
  intent: { kind: "login"; redirect: string } | { kind: "link"; userId: string };
}

const Method = z.object({ method: z.enum(["google", "microsoft"]) });
const StartQuery = z.object({ redirect: z.string().max(512).optional() });
const CallbackQuery = z.object({
  code: z.string().max(4096).optional(),
  state: z.string().max(128).optional(),
  error: z.string().max(256).optional(),
});

/** Only same-app paths: "/inbox" yes, "//evil.com" or "https://…" no. */
export function safeRedirectPath(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

export async function authRoutes(app: FastifyInstance, opts: { providers: Partial<Record<LoginMethod, OidcProvider>> }) {
  const { config, db, redis } = app.deps;
  const redirectUri = (method: LoginMethod) => `${config.apiOrigin}/v1/auth/${method}/callback`;
  const stateCookieOptions = {
    path: "/v1/auth",
    httpOnly: true,
    secure: config.cookies.secure,
    sameSite: "lax" as const,
    maxAge: STATE_TTL_SECONDS,
  };

  const failTo = (reply: FastifyReply, code: string, page: "/sign-in" | "/settings" = "/sign-in") => {
    reply.clearCookie(config.cookies.oauthState, stateCookieOptions);
    const param = page === "/settings" ? "link_error" : "error";
    return reply.redirect(`${config.webOrigin}${page}?${param}=${encodeURIComponent(code)}`, 303);
  };

  const limits = { rateLimit: { max: 20, timeWindow: "1 minute" } };

  /** Stores the pending request, binds its state to this browser and returns the provider URL. */
  async function begin(reply: FastifyReply, provider: OidcProvider, intent: PendingAuth["intent"]) {
    const state = randomToken(32);
    const pending: PendingAuth = { method: provider.method, codeVerifier: randomToken(48), nonce: randomToken(32), intent };
    await redis.set(`oauth:login:${state}`, JSON.stringify(pending), "EX", STATE_TTL_SECONDS);
    // Ties the state to this browser, so a link with someone else's state can't sign you in.
    reply.setCookie(config.cookies.oauthState, state, stateCookieOptions);
    return provider.authorizeUrl({
      state,
      nonce: pending.nonce,
      codeVerifier: pending.codeVerifier,
      redirectUri: redirectUri(provider.method),
    });
  }

  app.get("/auth/:method/start", { config: limits }, async (request, reply) => {
    const { method } = Method.parse(request.params);
    const provider = opts.providers[method];
    if (!provider) return failTo(reply, "provider_not_configured");
    const redirect = safeRedirectPath(StartQuery.parse(request.query).redirect);
    return reply.redirect(await begin(reply, provider, { kind: "login", redirect }), 302);
  });

  // A POST with the CSRF token, so another site can't start a link in your session.
  app.post("/auth/:method/link", { config: limits, preHandler: requireSession }, async (request, reply) => {
    const { method } = Method.parse(request.params);
    const provider = opts.providers[method];
    if (!provider) throw new HttpError(404, "provider_not_configured", "This sign-in method isn't set up.");
    return { url: await begin(reply, provider, { kind: "link", userId: request.session!.userId }) };
  });

  app.get("/auth/:method/callback", { config: limits }, async (request, reply) => {
    const { method } = Method.parse(request.params);
    const query = CallbackQuery.parse(request.query);
    const provider = opts.providers[method];
    if (!provider) return failTo(reply, "provider_not_configured");

    const cookieState = request.cookies[config.cookies.oauthState];
    // GETDEL makes each state single-use.
    const stored = query.state && cookieState && safeEqual(cookieState, query.state)
      ? await redis.getdel(`oauth:login:${query.state}`)
      : null;
    const pending = stored ? (JSON.parse(stored) as PendingAuth) : null;
    const page = pending?.intent.kind === "link" ? "/settings" : "/sign-in";

    if (query.error) return failTo(reply, query.error === "access_denied" ? "access_denied" : "provider_error", page);
    if (!query.code || !query.state) return failTo(reply, "invalid_callback");
    if (!cookieState || !safeEqual(cookieState, query.state)) return failTo(reply, "state_mismatch");
    if (!pending) return failTo(reply, "state_expired");
    if (pending.method !== method) return failTo(reply, "state_mismatch", page);
    // A link finishes only in the session that started it.
    if (pending.intent.kind === "link" && request.session?.userId !== pending.intent.userId) {
      return failTo(reply, "session_changed", page);
    }

    try {
      const identity = await provider.exchange({
        code: query.code,
        codeVerifier: pending.codeVerifier,
        redirectUri: redirectUri(method),
        nonce: pending.nonce,
      });

      if (pending.intent.kind === "link") {
        await linkIdentity(db, pending.intent.userId, identity, config.auditHmacKey, request.id);
        reply.clearCookie(config.cookies.oauthState, stateCookieOptions);
        return reply.redirect(`${config.webOrigin}/settings?linked=${method}`, 303);
      }

      const { userId } = await findOrCreateUser(db, identity, config.auditHmacKey, request.id);
      const session = await createSession(db, config.sessionSecrets, userId);
      reply.clearCookie(config.cookies.oauthState, stateCookieOptions);
      setSessionCookie(reply, config, session.cookieValue, session.expiresAt);
      return reply.redirect(`${config.webOrigin}${pending.intent.redirect}`, 303);
    } catch (error) {
      if (error instanceof AccountConflictError) return failTo(reply, "email_in_use", page);
      if (error instanceof LinkError) return failTo(reply, error.code, page);
      if (error instanceof OidcError) {
        request.log.warn({ code: error.code, method }, "sign-in failed");
        return failTo(reply, "sign_in_failed", page);
      }
      throw error;
    }
  });
}
