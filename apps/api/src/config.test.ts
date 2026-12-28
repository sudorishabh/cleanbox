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

  const production = (over: Record<string, string> = {}) =>
    testEnv({ NODE_ENV: "production", API_ORIGIN: "https://api.example.com", TRUST_PROXY: "1", ...over });

  it("starts in production with https, secure cookies and a proxy setting", () => {
    const config = loadConfig(production());
    expect(config.cookies).toEqual({ secure: true, session: "__Host-cb_session", oauthState: "__Secure-cb_oauth_state" });
    expect(config.trustProxy).toBe(1);
    expect(config.hsts).toBe(true);
  });

  it.each([
    ["plain http", { API_ORIGIN: "http://api.example.com" }, /API_ORIGIN/],
    ["secure cookies turned off", { COOKIE_SECURE: "false" }, /COOKIE_SECURE/],
    ["no proxy setting", { TRUST_PROXY: "" }, /TRUST_PROXY: required/],
    ["every proxy trusted", { TRUST_PROXY: "true" }, /TRUST_PROXY: trusting every proxy/],
  ])("refuses to start in production with %s", (_label, over, error) => {
    expect(() => loadConfig(production(over))).toThrow(error);
  });

  it("accepts a previous session secret for rotation, and checks its length without echoing it", () => {
    const previous = "p".repeat(40);
    expect(loadConfig(testEnv({ SESSION_SECRET_PREVIOUS: previous })).sessionSecrets.previous).toBe(previous);
    expect(() => loadConfig(testEnv({ SESSION_SECRET_PREVIOUS: "too-short-old-secret" }))).toThrow(
      /SESSION_SECRET_PREVIOUS(?![\s\S]*too-short-old-secret)/,
    );
  });

  it("leaves a sign-in provider off when its credentials are missing", () => {
    const config = loadConfig(testEnv({ MS_CLIENT_ID: "", MS_CLIENT_SECRET: "" }));
    expect(config.microsoft).toBeUndefined();
    expect(config.google?.clientId).toBe("google-client");
  });

  it("picks the cookie name and Secure flag from COOKIE_SECURE, not from the origin", () => {
    expect(loadConfig(testEnv()).cookies.session).toBe("cb_session");
    expect(loadConfig(testEnv({ API_ORIGIN: "https://api.example.com" })).cookies.secure).toBe(false);
    const secure = loadConfig(testEnv({ COOKIE_SECURE: "true" })).cookies;
    expect(secure).toMatchObject({ secure: true, session: "__Host-cb_session" });
  });

  it.each([
    ["false", false],
    ["2", 2],
    ["10.0.0.0/8, 192.168.1.4", ["10.0.0.0/8", "192.168.1.4"]],
  ])("reads TRUST_PROXY=%s", (value, expected) => {
    expect(loadConfig(testEnv({ TRUST_PROXY: value })).trustProxy).toEqual(expected);
  });

  it("turns Gmail push on only with the topic, audience and service account all set", () => {
    expect(loadConfig(testEnv()).gmailPush).toBeUndefined();
    const push = {
      GOOGLE_PUBSUB_TOPIC: "projects/p/topics/gmail",
      GOOGLE_PUBSUB_PUSH_AUDIENCE: "https://api.example.com/v1/webhooks/gmail",
      GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT: "push@p.iam.gserviceaccount.com",
    };
    expect(loadConfig(testEnv(push)).gmailPush).toEqual({
      topic: push.GOOGLE_PUBSUB_TOPIC,
      audience: push.GOOGLE_PUBSUB_PUSH_AUDIENCE,
      serviceAccount: push.GOOGLE_PUBSUB_PUSH_SERVICE_ACCOUNT,
    });
    expect(() => loadConfig(testEnv({ GOOGLE_PUBSUB_TOPIC: push.GOOGLE_PUBSUB_TOPIC }))).toThrow(/GOOGLE_PUBSUB_/);
  });

  it("rejects a TRUST_PROXY it can't read", () => {
    expect(() => loadConfig(testEnv({ TRUST_PROXY: "my-proxy" }))).toThrow(/TRUST_PROXY/);
  });
});
