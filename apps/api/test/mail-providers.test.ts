import { describe, expect, it } from "vitest";
import { loadConfig, pushSettings } from "../src/config";
import { createMailProviders } from "../src/mail/providers";
import { testEnv } from "./helpers";

describe("mail providers", () => {
  it("offers Outlook through the Microsoft sign-in app, at its tenant", () => {
    const providers = createMailProviders(loadConfig(testEnv({ MS_TENANT: "organizations" })));
    expect(providers.gmail).toBeUndefined();
    const url = new URL(
      providers.outlook!.authorizeUrl({
        state: "s",
        codeChallenge: "c",
        redirectUri: "http://localhost:4000/v1/mailboxes/oauth/microsoft/callback",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize");
    expect(url.searchParams.get("client_id")).toBe("ms-client");
  });

  it("has no Outlook without the Microsoft client", () => {
    expect(createMailProviders(loadConfig(testEnv({ MS_CLIENT_ID: "", MS_CLIENT_SECRET: "" }))).outlook).toBeUndefined();
  });
});

describe("Outlook push settings", () => {
  it("is on only with the Microsoft client and an https webhook address", () => {
    expect(pushSettings(loadConfig(testEnv())).webhookBaseUrl).toBeUndefined();
    expect(pushSettings(loadConfig(testEnv({ PUBLIC_WEBHOOK_BASE_URL: "https://api.example.com" })))).toEqual({
      gmailTopic: undefined,
      webhookBaseUrl: "https://api.example.com",
    });
    expect(
      pushSettings(loadConfig(testEnv({ PUBLIC_WEBHOOK_BASE_URL: "https://api.example.com", MS_CLIENT_ID: "", MS_CLIENT_SECRET: "" }))).webhookBaseUrl,
    ).toBeUndefined();
    expect(() => loadConfig(testEnv({ PUBLIC_WEBHOOK_BASE_URL: "http://localhost:4000" }))).toThrow(/PUBLIC_WEBHOOK_BASE_URL/);
  });
});
