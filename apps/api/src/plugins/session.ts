import { safeEqual } from "@clearbox/shared/crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import type { Config } from "../config";
import { resolveSession, type ActiveSession } from "../auth/sessions";
import { HttpError } from "./errors";

declare module "fastify" {
  interface FastifyRequest {
    session: ActiveSession | null;
  }
  interface FastifyContextConfig {
    /** Set false on routes verified another way (webhooks, OAuth callbacks). */
    csrf?: boolean;
  }
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function sessionCookieName(config: Config): string {
  // __Host- requires Secure, which plain-http localhost can't always honour.
  return config.secureCookies ? "__Host-cb_session" : "cb_session";
}

export function setSessionCookie(reply: FastifyReply, config: Config, value: string, expiresAt: Date) {
  reply.setCookie(sessionCookieName(config), value, {
    path: "/",
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "lax",
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply, config: Config) {
  reply.clearCookie(sessionCookieName(config), {
    path: "/",
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "lax",
  });
}

/** Origin of a request, from Origin or (if a browser left it out) Referer. */
function requestOrigin(request: FastifyRequest): string | null {
  const origin = request.headers.origin;
  if (origin && origin !== "null") return origin;
  const referer = request.headers.referer;
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

async function sessionPlugin(app: FastifyInstance) {
  const { config, db } = app.deps;
  app.decorateRequest("session", null);

  app.addHook("onRequest", async (request, reply) => {
    const raw = request.cookies[sessionCookieName(config)];
    if (raw) {
      request.session = await resolveSession(db, config.sessionSecret, raw);
      if (!request.session) clearSessionCookie(reply, config);
      else if (request.session.renewed) setSessionCookie(reply, config, raw, request.session.expiresAt);
    }

    if (!MUTATING.has(request.method) || request.routeOptions.config?.csrf === false) return;

    // Every mutation must come from the web app's origin.
    if (requestOrigin(request) !== config.webOrigin) {
      throw new HttpError(403, "bad_origin", "This request did not come from Clearbox.");
    }
    // Signed-in mutations must also carry the session's CSRF token.
    if (request.session) {
      const token = request.headers["x-csrf-token"];
      if (typeof token !== "string" || !safeEqual(token, request.session.csrfToken)) {
        throw new HttpError(403, "bad_csrf", "Your session token is missing or out of date. Reload the page.");
      }
    }
  });
}

export const session = fp(sessionPlugin, { name: "session" });

/** preHandler for routes that need a signed-in user. */
export async function requireSession(request: FastifyRequest) {
  if (!request.session) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
}
