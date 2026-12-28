import { describe, expect, it } from "vitest";
import { testEnv } from "../test/helpers";
import { loadConfig } from "./config";

describe("loadConfig", () => {
  it("names missing variables without echoing secret values", () => {
    const env = testEnv({ SESSION_SECRET: "short-secret-value" });
    delete env.DATABASE_URL;
    let message = "";
    try {
      loadConfig(env);
    } catch (e) {
      message = String(e);
    }
    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("SESSION_SECRET");
    expect(message).not.toContain("short-secret-value");
  });

  it("requires https in production", () => {
    expect(() => loadConfig(testEnv({ NODE_ENV: "production" }))).toThrow(/https/);
  });

  it("leaves a sign-in provider off when its credentials are missing", () => {
    const config = loadConfig(testEnv({ MS_CLIENT_ID: "", MS_CLIENT_SECRET: "" }));
    expect(config.microsoft).toBeUndefined();
    expect(config.google?.clientId).toBe("google-client");
  });

  it("uses secure cookies only on https", () => {
    expect(loadConfig(testEnv()).secureCookies).toBe(false);
    expect(loadConfig(testEnv({ API_ORIGIN: "https://api.example.com" })).secureCookies).toBe(true);
  });
});
