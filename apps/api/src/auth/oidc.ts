import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { Config } from "../config";

export type LoginMethod = "google" | "microsoft";

/** A verified identity from an ID token. */
export interface OidcIdentity {
  method: LoginMethod;
  /** Google "sub", or Microsoft "tid:oid" (oid is unique only within a tenant). */
  subject: string;
  email: string;
  /** Whether the provider vouches that this person controls the address. */
  emailVerified: boolean;
  name: string | null;
}

export interface OidcProvider {
  method: LoginMethod;
  authorizeUrl(input: { state: string; nonce: string; codeVerifier: string; redirectUri: string }): string;
  /** Exchanges the code and verifies the ID token (signature, issuer, audience, expiry, nonce). */
  exchange(input: { code: string; codeVerifier: string; redirectUri: string; nonce: string }): Promise<OidcIdentity>;
}

export class OidcError extends Error {
  constructor(readonly code: "token_exchange_failed" | "invalid_id_token" | "email_missing") {
    super(code);
    this.name = "OidcError";
  }
}

interface Endpoints {
  authorize: string;
  token: string;
  jwks: JWTVerifyGetKey;
}

export interface OidcDeps {
  fetch?: typeof fetch;
  /** Overrides the provider key sets (tests use local keys). */
  jwks?: Partial<Record<LoginMethod, JWTVerifyGetKey>>;
}

const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

function buildProvider(
  method: LoginMethod,
  client: { clientId: string; clientSecret: string },
  endpoints: Endpoints,
  verifyIssuer: (payload: JWTPayload) => boolean,
  toIdentity: (payload: JWTPayload) => OidcIdentity,
  doFetch: typeof fetch,
): OidcProvider {
  return {
    method,
    authorizeUrl({ state, nonce, codeVerifier, redirectUri }) {
      const url = new URL(endpoints.authorize);
      url.search = new URLSearchParams({
        client_id: client.clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: "openid email profile",
        state,
        nonce,
        code_challenge: pkceChallenge(codeVerifier),
        code_challenge_method: "S256",
        prompt: "select_account",
      }).toString();
      return url.toString();
    },
    async exchange({ code, codeVerifier, redirectUri, nonce }) {
      const res = await doFetch(endpoints.token, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: client.clientId,
          client_secret: client.clientSecret,
          code_verifier: codeVerifier,
        }),
      });
      // The response body is never logged: it holds tokens.
      if (!res.ok) throw new OidcError("token_exchange_failed");
      const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
      if (typeof body?.id_token !== "string") throw new OidcError("token_exchange_failed");

      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(body.id_token, endpoints.jwks, {
          audience: client.clientId,
          algorithms: ["RS256"],
          clockTolerance: 60,
        }));
      } catch {
        throw new OidcError("invalid_id_token");
      }
      if (!verifyIssuer(payload) || payload.nonce !== nonce) throw new OidcError("invalid_id_token");
      return toIdentity(payload);
    },
  };
}

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);

export function createOidcProviders(config: Config, deps: OidcDeps = {}): Partial<Record<LoginMethod, OidcProvider>> {
  const doFetch = deps.fetch ?? fetch;
  const providers: Partial<Record<LoginMethod, OidcProvider>> = {};

  if (config.google) {
    providers.google = buildProvider(
      "google",
      config.google,
      {
        authorize: "https://accounts.google.com/o/oauth2/v2/auth",
        token: "https://oauth2.googleapis.com/token",
        jwks: deps.jwks?.google ?? createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs")),
      },
      (p) => p.iss === "https://accounts.google.com" || p.iss === "accounts.google.com",
      (p) => {
        const email = str(p.email);
        if (!p.sub || !email) throw new OidcError("email_missing");
        return {
          method: "google",
          subject: p.sub,
          email: email.toLowerCase(),
          emailVerified: p.email_verified === true,
          name: str(p.name),
        };
      },
      doFetch,
    );
  }

  if (config.microsoft) {
    const tenant = encodeURIComponent(config.microsoft.tenant);
    const base = `https://login.microsoftonline.com/${tenant}`;
    providers.microsoft = buildProvider(
      "microsoft",
      config.microsoft,
      {
        authorize: `${base}/oauth2/v2.0/authorize`,
        token: `${base}/oauth2/v2.0/token`,
        jwks: deps.jwks?.microsoft ?? createRemoteJWKSet(new URL(`${base}/discovery/v2.0/keys`)),
      },
      // With the "common" tenant the issuer names the user's own tenant, so it must match tid.
      (p) => typeof p.tid === "string" && p.iss === `https://login.microsoftonline.com/${p.tid}/v2.0`,
      (p) => {
        const oid = str(p.oid);
        const email = str(p.email) ?? str(p.preferred_username);
        if (!oid || !email || !email.includes("@")) throw new OidcError("email_missing");
        return {
          method: "microsoft",
          subject: `${String(p.tid)}:${oid}`,
          email: email.toLowerCase(),
          // Entra's email claim is not proof of ownership, so it is never used to link accounts.
          emailVerified: false,
          name: str(p.name),
        };
      },
      doFetch,
    );
  }
  return providers;
}
