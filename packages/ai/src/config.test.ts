import { describe, expect, it } from "vitest";
import { costOf, loadAiConfig } from "./config";

describe("loadAiConfig", () => {
  it("is off without a key, with the design's defaults", () => {
    const c = loadAiConfig({});
    expect(c.enabled).toBe(false);
    expect(c.fast).toEqual({ model: "gpt-6-luna", effort: "low" });
    expect(c.search).toEqual({ model: "gpt-6-luna", effort: "none" });
    expect(c.strong).toEqual({ model: "gpt-6.1-sol", effort: "low" });
    expect(c.unsureThreshold).toBe(0.6);
    expect(c.dailyTokenLimitPerUser).toBeUndefined();
  });

  it("treats blank values as unset, like an untouched .env.example", () => {
    const c = loadAiConfig({ OPENAI_API_KEY: "", AI_MODEL_FAST: "", AI_DAILY_TOKEN_LIMIT_PER_USER: "" });
    expect(c.enabled).toBe(false);
    expect(c.fast.model).toBe("gpt-6-luna");
  });

  it("rejects a model that isn't on the allowlist", () => {
    expect(() => loadAiConfig({ AI_MODEL_FAST: "gpt-6-astra" })).toThrow(/AI_MODEL_FAST/);
  });

  it("never echoes the key when it's malformed", () => {
    let message = "";
    try {
      loadAiConfig({ OPENAI_API_KEY: "sk-short" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/OPENAI_API_KEY/);
    expect(message).not.toContain("sk-short");
  });

  it("reads prices and checks their shape", () => {
    const c = loadAiConfig({
      AI_PRICES_JSON: JSON.stringify({ "gpt-6-luna": { input: 0.4, cached_input: 0.04, output: 1.6 } }),
    });
    expect(c.prices["gpt-6-luna"]).toEqual({ input: 0.4, cachedInput: 0.04, output: 1.6 });
    expect(() => loadAiConfig({ AI_PRICES_JSON: "{oops" })).toThrow(/AI_PRICES_JSON/);
    expect(() => loadAiConfig({ AI_PRICES_JSON: '{"gpt-6-luna":{"input":1}}' })).toThrow(/AI_PRICES_JSON/);
  });

  it("keeps the per-user rate within the global one", () => {
    expect(() => loadAiConfig({ AI_CLASSIFY_MAX_PER_MINUTE: "10", AI_CLASSIFY_MAX_PER_MINUTE_PER_USER: "20" })).toThrow(/PER_USER/);
  });
});

describe("costOf", () => {
  const prices = { "gpt-6-luna": { input: 0.4, cachedInput: 0.04, output: 1.6 } } as const;
  it("charges cached input at its own price and output including reasoning", () => {
    const usd = costOf(prices, "gpt-6-luna", { inputTokens: 2000, cachedTokens: 1000, outputTokens: 500 });
    expect(usd).toBeCloseTo((1000 * 0.4 + 1000 * 0.04 + 500 * 1.6) / 1e6, 12);
  });
  it("is null for a model without a price", () => {
    expect(costOf(prices, "gpt-6.1-sol", { inputTokens: 1, cachedTokens: 0, outputTokens: 1 })).toBeNull();
  });
});
