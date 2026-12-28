import { API_URL } from "@/lib/env";
import type { AuthService, SessionUser } from "../types";
import { apiFetch, setCsrfToken, UnauthenticatedError } from "./client";

export const apiAuthService: AuthService = {
  async getSession() {
    try {
      const me = await apiFetch<{
        user: Omit<SessionUser, "identities">;
        identities: SessionUser["identities"];
        csrfToken: string;
      }>("/me");
      setCsrfToken(me.csrfToken);
      return { ...me.user, identities: me.identities };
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
