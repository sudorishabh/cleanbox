import { randomToken } from "@clearbox/shared/crypto";
import { safeEqual } from "@clearbox/shared/crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { OidcError, type LoginMethod, type OidcProvider } from "../auth/oidc";
import { createSession } from "../auth/sessions";
import { AccountConflictError, findOrCreateUser } from "../auth/users";
import { setSessionCookie } from "../plugins/session";

const STATE_TTL_SECONDS = 600;
const STATE_COOKIE = "cb_oauth_state";

interface PendingLogin {
  method: LoginMethod;
  codeVerifier: string;
  nonce: string;
  redirect: string;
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
    secure: config.secureCookies,
    sameSite: "lax" as const,
    maxAge: STATE_TTL_SECONDS,
  };

  const failTo = (reply: FastifyReply, code: string) => {
    reply.clearCookie(STATE_COOKIE, stateCookieOptions);
    return reply.redirect(`${config.webOrigin}/sign-in?error=${encodeURIComponent(code)}`, 303);
  };

  const limits = { rateLimit: { max: 20, timeWindow: "1 minute" } };

  app.get("/auth/:method/start", { config: limits }, async (request, reply) => {
    const { method } = Method.parse(request.params);
    const provider = opts.providers[method];
    if (!provider) return failTo(reply, "provider_not_configured");

    const state = randomToken(32);
    const pending: PendingLogin = {
      method,
      codeVerifier: randomToken(48),
      nonce: randomToken(32),
      redirect: safeRedirectPath(StartQuery.parse(request.query).redirect),
    };
    await redis.set(`oauth:login:${state}`, JSON.stringify(pending), "EX", STATE_TTL_SECONDS);
    // Ties the state to this browser, so a link with someone else's state can't sign you in.
    reply.setCookie(STATE_COOKIE, state, stateCookieOptions);
    return reply.redirect(
      provider.authorizeUrl({ state, nonce: pending.nonce, codeVerifier: pending.codeVerifier, redirectUri: redirectUri(method) }),
      302,
    );
  });

  app.get("/auth/:method/callback", { config: limits }, async (request, reply) => {
    const { method } = Method.parse(request.params);
    const query = CallbackQuery.parse(request.query);
    const provider = opts.providers[method];
    if (!provider) return failTo(reply, "provider_not_configured");
    if (query.error) return failTo(reply, query.error === "access_denied" ? "access_denied" : "provider_error");
    if (!query.code || !query.state) return failTo(reply, "invalid_callback");

    const cookieState = request.cookies[STATE_COOKIE];
    if (!cookieState || !safeEqual(cookieState, query.state)) return failTo(reply, "state_mismatch");

    // GETDEL makes each state single-use.
    const stored = await redis.getdel(`oauth:login:${query.state}`);
    if (!stored) return failTo(reply, "state_expired");
    const pending = JSON.parse(stored) as PendingLogin;
    if (pending.method !== method) return failTo(reply, "state_mismatch");

    try {
      const identity = await provider.exchange({
        code: query.code,
        codeVerifier: pending.codeVerifier,
        redirectUri: redirectUri(method),
        nonce: pending.nonce,
      });
      const { userId } = await findOrCreateUser(db, identity, config.auditHmacKey, request.id);
      const session = await createSession(db, config.sessionSecret, userId);
      reply.clearCookie(STATE_COOKIE, stateCookieOptions);
      setSessionCookie(reply, config, session.cookieValue, session.expiresAt);
      return reply.redirect(`${config.webOrigin}${pending.redirect}`, 303);
    } catch (error) {
      if (error instanceof AccountConflictError) return failTo(reply, "email_in_use");
      if (error instanceof OidcError) {
        request.log.warn({ code: error.code, method }, "sign-in failed");
        return failTo(reply, "sign_in_failed");
      }
      throw error;
    }
  });
}
