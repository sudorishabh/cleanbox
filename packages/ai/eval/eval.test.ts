import { CLASSIFIED_TYPES, type ClassificationWire } from "@clearbox/shared";
import { describe, expect, it } from "vitest";
import { escapeXml } from "../src/classify/input";
import { LlmError, type LlmProvider, type StructuredRequest, type StructuredResult } from "../src/provider";
import { evaluate, forReport } from "./evaluate";
import { loadFixtures, type EvalFixture } from "./fixtures";
import { actionItemCovered, score, statusFor, type FixtureResult } from "./metrics";
import { renderReport, suggestThreshold } from "./report";

const fixtures = loadFixtures();

describe("eval fixtures", () => {
  it("has at least 6 threads of every type, about 48 in all", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(48);
    for (const t of CLASSIFIED_TYPES) expect(fixtures.filter((f) => f.expected.type === t).length, t).toBeGreaterThanOrEqual(6);
  });

  it("labels a status that detectStatus gives for the labeled expectation", () => {
    for (const f of fixtures) {
      if (f.expected.status === null) continue;
      expect(statusFor(f, f.expected.response_expectation), f.id).toBe(f.expected.status);
    }
  });

  it("uses only the fictional user's and fictional senders' addresses", () => {
    for (const f of fixtures) {
      for (const m of f.messages) {
        for (const p of [m.from, ...m.to, ...m.cc]) expect(p.email, f.id).not.toMatch(/@(gmail|yahoo|hotmail|teri)\./i);
        if (m.fromMe) expect(["alex.morgan@northwindlabs.co", "alex@morganadvisory.co"]).toContain(m.from.email);
      }
    }
  });
});

/** Answers each fixture with its own labels, found by the subject in the email block. */
function perfectModel(over: (f: EvalFixture) => Partial<ClassificationWire> = () => ({})) {
  const bySubject = fixtures.map((f) => [`<subject>${escapeXml(f.subject)}</subject>`, f] as const);
  const provider: LlmProvider = {
    async structured<T>(r: StructuredRequest<T>) {
      const f = bySubject.find(([s]) => r.input[1]!.includes(s))![1];
      const e = f.expected;
      const output: ClassificationWire = {
        type: e.type,
        response_expectation: e.response_expectation,
        priority: { level: e.priority ?? "low", reasons: [] },
        action_items: e.action_items.map((text) => ({ text, due: null })),
        meeting: e.meeting && {
          title: "Meeting",
          start: e.meeting.start,
          end: e.meeting.end ?? e.meeting.start,
          all_day: false,
          location: null,
          join_url: null,
          change: e.meeting.change ?? "invite",
        },
        reason: `Because of ${f.subject}`,
        confidence: 0.9,
        ...over(f),
      };
      return {
        ok: true,
        output,
        responseId: "resp",
        model: "gpt-6-luna",
        usage: { inputTokens: 1200, cachedTokens: 1100, outputTokens: 300, reasoningTokens: 200 },
        latencyMs: 1000,
      } as StructuredResult<T>;
    },
  };
  return provider;
}

const settings = { model: "gpt-6-luna" as const, effort: "low" as const };
const prices = { "gpt-6-luna": { input: 1, cachedInput: 0.1, output: 4 } };

describe("evaluate and score", () => {
  it("scores a perfect model at 100% across the board, with cost per email", async () => {
    const results = await evaluate({ provider: perfectModel(), settings, variants: ["base"], fixtures, prices });
    const m = score(fixtures, results, 0.6);
    expect(m).toMatchObject({ fixtures: fixtures.length, answered: fixtures.length, accuracy: 1, typeAccuracy: 1, expectationAccuracy: 1 });
    expect(m.statusAccuracy.rate).toBe(1);
    expect(m.actionItems.recall).toBe(1);
    expect(m.meetings.start).toBe(m.meetings.of);
    expect(m.meetings.of).toBeGreaterThan(0);
    for (const t of CLASSIFIED_TYPES) expect(m.perType[t]).toMatchObject({ precision: 1, recall: 1 });
    expect(m.tokens.cachedShare).toBeCloseTo(1100 / 1200);
    // (100 uncached × $1 + 1100 cached × $0.10 + 300 × $4) per million tokens.
    expect(m.cost.perEmailUsd).toBeCloseTo((100 + 110 + 1200) / 1e6, 10);
  });

  it("counts mistakes in the confusion matrix and the unsure table", async () => {
    const provider = perfectModel((f) => (f.expected.type === "promotion" ? { type: "newsletter", confidence: 0.55 } : {}));
    const m = score(fixtures, await evaluate({ provider, settings, variants: ["base"], fixtures, prices: {} }), 0.6);
    expect(m.confusion.promotion.newsletter).toBe(6);
    expect(m.perType.promotion.recall).toBe(0);
    expect(m.perType.newsletter.precision).toBeCloseTo(6 / 12);
    expect(m.unsure.rate).toBeCloseTo(6 / fixtures.length);
    expect(m.unsure.accuracyWhenSure).toBe(1);
    expect(suggestThreshold(m)).toBe(0.6);
    expect(m.cost.totalUsd).toBeNull();
  });

  it("records a refusal or an error without stopping, retrying rate limits", async () => {
    let calls = 0;
    const flaky: LlmProvider = {
      async structured() {
        calls++;
        if (calls === 1) throw new LlmError("rate_limited", 10, 429);
        if (calls === 2) throw new LlmError("unavailable", undefined, 503);
        return { ok: false, reason: "refusal", responseId: "r", model: "gpt-6-luna", usage: { inputTokens: 1, cachedTokens: 0, outputTokens: 1, reasoningTokens: 0 }, latencyMs: 5 };
      },
    };
    const two = fixtures.slice(0, 2);
    const results = await evaluate({ provider: flaky, settings, variants: ["base"], fixtures: two, prices: {}, concurrency: 1, sleep: async () => {} });
    expect(results.map((r) => r.outcome)).toEqual(["error:unavailable", "refusal"]);
    expect(score(two, results, 0.6).failures).toEqual({ "error:unavailable": 1, refusal: 1 });
  });
});

describe("action item matching", () => {
  it("matches by meaning words, not exact wording", () => {
    expect(actionItemCovered("Send the signed SOW to Lena", ["Send Lena the signed SOW by Friday"])).toBe(true);
    expect(actionItemCovered("Review the onboarding flow v3", ["Book a dentist appointment"])).toBe(false);
  });
});

describe("what's written to disk", () => {
  it("keeps labels and numbers, never the model's wording or the email", async () => {
    const results = await evaluate({ provider: perfectModel(), settings, variants: ["base", "examples"], fixtures, prices });
    const saved = JSON.stringify(results.map(forReport));
    const report = renderReport({
      date: "2027-01-13",
      model: "gpt-6-luna",
      effort: "low",
      threshold: 0.6,
      pricesConfigured: true,
      runs: (["base", "examples"] as const).map((variant) => ({ variant, metrics: score(fixtures, results.filter((r: FixtureResult) => r.variant === variant), 0.6) })),
    });
    for (const f of fixtures) {
      for (const text of [f.subject, f.messages[0]!.text.slice(0, 40), ...f.expected.action_items]) {
        expect(saved).not.toContain(text);
        expect(report).not.toContain(text);
      }
    }
    expect(report).toContain("## Current prompt");
    expect(report).toContain("## Longer prompt with examples (cacheable)");
    expect(report).toContain("Nothing changes without your OK.");
  });
});
