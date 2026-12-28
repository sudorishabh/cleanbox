import type { AuthService, SessionUser } from "../types";

const DEMO_USER: SessionUser = {
  id: "demo-user",
  email: "alex@morganadvisory.co",
  name: "Alex Morgan",
  timezone: "UTC",
};

/** The demo is always signed in. */
export const mockAuthService: AuthService = {
  async getSession() {
    return { ...DEMO_USER };
  },
  signInUrl(_provider, next = "/") {
    return next;
  },
  async signOut() {},
};
