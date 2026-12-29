import { describe, expect, it } from "vitest";
import { SUMMARY_PROMPT } from "../src/features/prompts";
import { LlmError, type LlmProvider, type StructuredRequest, type StructuredResult } from "../src/provider";
import { factsCovered, scoreSummaries, unsupportedTerms, type SummaryMetrics } from "./summary-metrics";
import { loadSummaryFixtures, type SummaryFixture } from "./summary-fixtures";
import { renderSummaryReport, summaryAdvice } from "./summary-report";
import { evaluateSummaries, sideBySide, tally } from "./summary-run";

const fixtures = loadSummaryFixtures();

const fixture: SummaryFixture = {
  id: "s-test",
  account: "work",
  now: "2027-01-13T18:00:00.000Z",
  subject: "Renewal",
  messages: [1, 2, 3].map((n) => ({
    from: { name: "Priya Raman", email: "priya@ledgerline.io" },
    to: [{ name: "Alex Morgan", email: "alex.morgan@northwindlabs.co" }],
    cc: [],
    sentAt: `2027-01-0${n}T09:00:00.000Z`,
    fromMe: false,
    text: n === 3 ? "Final: the price is $18,400 and we need your answer by Jan 20 (Wednesday)." : "Earlier: $17,000 by Friday.",
  })),
  key_facts: [
    { fact: "Price is $18,400", any_of: ["18,400", "18.4k"] },
    { fact: "Answer by January 20", any_of: ["January 20", "Jan 20"] },
    { fact: "From Priya", any_of: ["Priya"] },
  ],
};

describe("summary fixtures", () => {
  it("has 30 valid threads whose key facts are all in the text", () => {
    expect(fixtures).toHaveLength(30);
    for (const f of fixtures) {
      const text = f.messages.map((m) => m.text).join("\n").toLowerCase();
      for (const k of f.key_facts) expect(k.any_of.some((s) => text.includes(s.toLowerCase())), `${f.id}: ${k.fact}`).toBe(true);
      const times = f.messages.map((m) => Date.parse(m.sentAt));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(times.every((t) => t < Date.parse(f.now))).toBe(true);
    }
  });

  it("uses only fictional addresses on the eval user's two accounts", () => {
    const mine = new Set(["alex.morgan@northwindlabs.co", "alex@morganadvisory.co"]);
    for (const f of fixtures) for (const m of f.messages) expect(m.fromMe).toBe(mine.has(m.from.email));
  });
});

describe("factsCovered and unsupportedTerms", () => {
  it("counts a fact when any spelling appears", () => {
    expect(factsCovered(fixture, "Priya wants 18.4K by jan 20.")).toEqual([true, true, true]);
    expect(factsCovered(fixture, "Priya wants $17,000 by Friday.")).toEqual([false, false, true]);
  });

  it("flags names, dates and numbers the thread never mentions", () => {
    expect(unsupportedTerms(fixture, "Priya wants $18,400 by Wednesday, January 20.")).toEqual([]);
    expect(unsupportedTerms(fixture, "You owe Priya $19,000 by Monday; Marcus agreed.")).toEqual(["$19,000", "Monday", "Marcus"]);
  });
});

function fakeProvider(answer: (id: number) => Partial<StructuredResult<unknown>> | Error) {
  const requests: StructuredRequest<unknown>[] = [];
  const provider: LlmProvider = {
    async structured<T>(r: StructuredRequest<T>) {
      requests.push(r as StructuredRequest<unknown>);
      const a = answer(requests.length);
      if (a instanceof Error) throw a;
      return {
        ok: true,
        output: { summary: "Priya needs your answer on the $18,400 price by Jan 20." },
        responseId: "r",
        model: r.model,
        usage: { inputTokens: 1000, cachedTokens: 0, outputTokens: 100, reasoningTokens: 40 },
        latencyMs: r.model === "gpt-6.1-sol" ? 2000 : 800,
        ...a,
      } as StructuredResult<T>;
    },
  };
  return { provider, requests };
}

const arms = [
  { name: "gpt-6-luna (low)", model: "gpt-6-luna" as const, effort: "low" as const },
  { name: "gpt-6.1-sol (low)", model: "gpt-6.1-sol" as const, effort: "low" as const },
];
const prices = { "gpt-6-luna": { input: 1, cachedInput: 0.1, output: 4 } };

describe("evaluateSummaries", () => {
  it("summarizes each thread with each setup and scores them", async () => {
    const { provider, requests } = fakeProvider(() => ({}));
    const results = await evaluateSummaries({ provider, arms, fixtures: [fixture], prices, concurrency: 2 });
    expect(requests.map((r) => r.model).sort()).toEqual(["gpt-6-luna", "gpt-6.1-sol"]);
    expect(requests[0]).toMatchObject({ feature: "summary", instructions: SUMMARY_PROMPT });

    const luna = scoreSummaries([fixture], results, arms[0]!.name);
    expect(luna).toMatchObject({ answered: 1, factCoverage: 1, allFacts: 1, overLimit: 0, withUnsupported: 0, latency: { p50: 800 } });
    expect(luna.costPerSummary).toBeCloseTo(0.0014);
    // No price for sol yet: its cost stays unknown rather than zero.
    expect(scoreSummaries([fixture], results, arms[1]!.name).costPerSummary).toBeNull();
  });

  it("retries a rate limit and records other failures", async () => {
    const { provider } = fakeProvider((n) => (n === 1 ? new LlmError("rate_limited", 10, 429) : n === 3 ? ({ ok: false, reason: "refusal" } as never) : {}));
    const results = await evaluateSummaries({ provider, arms, fixtures: [fixture], prices, concurrency: 1, sleep: async () => {} });
    expect(results.map((r) => r.outcome)).toEqual(["answered", "refusal"]);
    expect(scoreSummaries([fixture], results, arms[1]!.name).failures).toEqual({ refusal: 1 });
  });
});

describe("side-by-side and tally", () => {
  it("hides which model wrote which summary, and counts the picks", () => {
    const results = fixtures.slice(0, 4).flatMap((f) => [
      { id: f.id, arm: "luna", outcome: "answered", summary: `luna says ${f.id}` },
      { id: f.id, arm: "sol", outcome: "answered", summary: `sol says ${f.id}` },
    ]);
    const { markdown, key } = sideBySide(fixtures.slice(0, 4), results, ["luna", "sol"], "2027-01-13-summaries");
    expect(markdown).not.toContain("luna (");
    expect(new Set(Object.values(key).map((k) => k.A)).size).toBe(2); // both orders occur
    const ids = Object.keys(key);

    // Pick "sol" on the first two threads, "Same" on the third, nothing on the fourth.
    let marked = markdown;
    for (const id of ids.slice(0, 2)) {
      const letter = key[id]!.A === "sol" ? "A" : "B";
      marked = marked.replace(`Pick (${id}): [ ] A  [ ] B`, `Pick (${id}): ${letter === "A" ? "[x] A  [ ] B" : "[ ] A  [x] B"}`);
    }
    marked = marked.replace(`Pick (${ids[2]}): [ ] A  [ ] B  [ ] Same`, `Pick (${ids[2]}): [ ] A  [ ] B  [x] Same`);
    expect(tally(marked, key)).toEqual({ wins: { luna: 0, sol: 2 }, same: 1, unmarked: [ids[3]], unclear: [] });
    expect(sideBySide(fixtures.slice(0, 4), results, ["luna", "sol"], "2027-01-13-summaries").key).toEqual(key);
  });
});

describe("summaryAdvice and the report", () => {
  const metrics = (arm: string, factCoverage: number, withUnsupported = 0): SummaryMetrics => ({
    arm,
    total: 30,
    answered: 30,
    failures: {},
    factCoverage,
    allFacts: factCoverage,
    overLimit: 0,
    withUnsupported,
    latency: { p50: 900, p95: 1500 },
    meanInputTokens: 1200,
    meanOutputTokens: 150,
    costPerSummary: null,
    perFixture: [{ id: "s-a", covered: 3, of: 4, unsupported: ["Marcus"] }],
  });

  it("moves only for a clear gain without more invented terms, and respects your picks", () => {
    const luna = metrics("luna", 0.8);
    expect(summaryAdvice(luna, metrics("sol", 0.9))).toMatch(/^Move summaries to `sol`/);
    expect(summaryAdvice(luna, metrics("sol", 0.82))).toMatch(/^Keep summaries on `luna`/);
    expect(summaryAdvice(luna, metrics("sol", 0.9, 0.2))).toMatch(/^Keep/);
    const preferLuna = { wins: { luna: 20, sol: 5 }, same: 5, unmarked: [], unclear: [] };
    expect(summaryAdvice(luna, metrics("sol", 0.9), preferLuna)).toMatch(/^Keep/);
  });

  it("renders numbers and flagged terms, not summaries", () => {
    const report = renderSummaryReport({ date: "2027-01-13", runs: [metrics("luna", 0.8), metrics("sol", 0.9)], pricesConfigured: false, sideBySideFile: "x.md" });
    expect(report).toContain("| Key facts present (mean) | 80% | 90% |");
    expect(report).toContain("| s-a | 3/4 (check: Marcus) | 3/4 (check: Marcus) |");
    expect(report).toContain("set `AI_PRICES_JSON`");
  });
});
