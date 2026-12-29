import { API_URL } from "@/lib/env";
import type { AuthService, SessionUser } from "../types";
import { apiFetch, setCsrfToken, UnauthenticatedError } from "./client";

/**
 * Keeps the server's copy of the user's time zone in step with the browser's, for the
 * morning briefing and relative dates in AI answers. A failure leaves the old one.
 */
async function syncTimeZone(stored: string): Promise<string> {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!zone || zone === stored) return stored;
  try {
    await apiFetch<void>("/me", { method: "PATCH", body: JSON.stringify({ timezone: zone }) });
    return zone;
  } catch {
    return stored;
  }
}

export const apiAuthService: AuthService = {
  async getSession() {
    try {
      const me = await apiFetch<{
        user: Omit<SessionUser, "identities" | "features">;
        identities: SessionUser["identities"];
        csrfToken: string;
        features?: SessionUser["features"];
      }>("/me");
      setCsrfToken(me.csrfToken);
      const timezone = await syncTimeZone(me.user.timezone);
      return { ...me.user, timezone, identities: me.identities, features: { ai: me.features?.ai ?? false } };
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        setCsrfToken(null);
        return null;
      }
      throw error;
    }
  },
  signInUrl(provider, next = "/") {
    return `${API_URL}/v1/auth/${provider}/start?redirect=${encodeURIComponent(next)}`;
  },
  async startLink(provider) {
    const { url } = await apiFetch<{ url: string }>(`/auth/${provider}/link`, { method: "POST" });
    return url;
  },
  async signOut() {
    await apiFetch<void>("/auth/logout", { method: "POST" });
    setCsrfToken(null);
  },
};
