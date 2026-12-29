import type { AuthService, SessionUser } from "../types";
import { ServiceError } from "./simulate";

const DEMO_USER: SessionUser = {
  id: "demo-user",
  email: "alex@morganadvisory.co",
  name: "Alex Morgan",
  timezone: "UTC",
  identities: [{ method: "google", email: "alex@morganadvisory.co" }],
  features: { ai: true },
};

/** The demo is always signed in. */
export const mockAuthService: AuthService = {
  async getSession() {
    return { ...DEMO_USER, identities: [...DEMO_USER.identities], features: { ...DEMO_USER.features } };
  },
  signInUrl(_provider, next = "/") {
    return next;
  },
  async startLink() {
    throw new ServiceError("Linking sign-in methods isn't available in the demo.");
  },
  async signOut() {},
};
