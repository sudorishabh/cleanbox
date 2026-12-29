import type { LlmUsage } from "../src/provider";
import type { SummaryFixture } from "./summary-fixtures";

/** One summary from one model setup ("arm"). The text stays in memory and in the side-by-side sheet. */
export interface SummaryResult {
  id: string;
  arm: string;
  /** "answered", a no-answer reason (refusal, incomplete, invalid_output), or "error:<code>". */
  outcome: string;
  summary?: string;
  usage?: LlmUsage;
  latencyMs?: number;
  costUsd?: number | null;
}

const lower = (s: string) => s.toLowerCase();

/** Which key facts the summary states, by any of each fact's spellings. */
export function factsCovered(fixture: SummaryFixture, summary: string): boolean[] {
  const text = lower(summary);
  return fixture.key_facts.map((k) => k.any_of.some((s) => text.includes(lower(s))));
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
/** Capitalized words a summary uses without naming anyone. */
const COMMON = new Set(
  "a an the you your yours they their he she his her it its this that these those we our i both after before once until if next also however meanwhile and but so then there here no yes per by on in at for to of with from".split(
    " ",
  ),
);

const normalizeNumber = (s: string) => s.replace(/[$,]/g, "").replace(/[.:]$/, "");

/**
 * Names, dates and numbers in the summary that appear nowhere in the thread: the automatic
 * check for invented facts (design §10). It can flag a harmless word; the side-by-side
 * review is where a person confirms.
 */
export function unsupportedTerms(fixture: SummaryFixture, summary: string): string[] {
  const people = fixture.messages.flatMap((m) => [m.from, ...m.to, ...m.cc]).map((p) => `${p.name ?? ""} ${p.email}`);
  const source = lower([fixture.subject, ...fixture.messages.map((m) => m.text), ...people].join("\n"));
  const sourceNumbers = source.replace(/(\d),(\d)/g, "$1$2");
  const found = new Set<string>();

  for (const raw of summary.match(/\$?\d[\d,.:]*%?/g) ?? []) {
    const n = normalizeNumber(raw);
    if (n && !sourceNumbers.includes(lower(n))) found.add(raw.replace(/[.,:]$/, ""));
  }
  for (const match of summary.matchAll(/\b[A-Z][A-Za-z'’-]+\b/g)) {
    const word = match[0];
    const base = lower(word.replace(/['’]s$/, ""));
    if (COMMON.has(base)) continue;
    const isDate = MONTHS.includes(base) || WEEKDAYS.includes(base);
    // Any word is capitalized at the start of a sentence, so only dates are checked there.
    const sentenceStart = /(^|[.!?:]\s+)$/.test(summary.slice(0, match.index));
    if (sentenceStart && !isDate) continue;
    // Dates count when written out or abbreviated ("Jan", "Thu") in the thread.
    if (isDate ? !source.includes(base) && !new RegExp(`\\b${base.slice(0, 3)}\\b`).test(source) : !source.includes(base)) found.add(word);
  }
  return [...found];
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export interface SummaryMetrics {
  arm: string;
  total: number;
  answered: number;
  failures: Record<string, number>;
  /** Mean share of key facts present, over answered summaries. */
  factCoverage: number | null;
  /** Share of answered summaries with every key fact. */
  allFacts: number | null;
  /** Share cut at the 70-word limit. */
  overLimit: number | null;
  /** Share with at least one name, date or number not in the thread. */
  withUnsupported: number | null;
  latency: { p50: number | null; p95: number | null };
  meanInputTokens: number | null;
  meanOutputTokens: number | null;
  /** Null until AI_PRICES_JSON has this model. */
  costPerSummary: number | null;
  perFixture: { id: string; covered: number; of: number; unsupported: string[] }[];
}

export function scoreSummaries(fixtures: SummaryFixture[], results: SummaryResult[], arm: string): SummaryMetrics {
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const mine = results.filter((r) => r.arm === arm);
  const answered = mine.filter((r) => r.outcome === "answered" && r.summary);
  const failures: Record<string, number> = {};
  for (const r of mine) if (r.outcome !== "answered") failures[r.outcome] = (failures[r.outcome] ?? 0) + 1;

  const perFixture = answered.map((r) => {
    const f = byId.get(r.id)!;
    const covered = factsCovered(f, r.summary!);
    return { id: r.id, covered: covered.filter(Boolean).length, of: covered.length, unsupported: unsupportedTerms(f, r.summary!) };
  });
  const share = (pred: (x: (typeof perFixture)[number]) => boolean) =>
    perFixture.length ? perFixture.filter(pred).length / perFixture.length : null;
  const latencies = mine.flatMap((r) => (r.latencyMs === undefined ? [] : [r.latencyMs])).sort((a, b) => a - b);
  const costs = mine.map((r) => r.costUsd);
  const priced = costs.length > 0 && costs.every((c) => typeof c === "number");

  return {
    arm,
    total: mine.length,
    answered: answered.length,
    failures,
    factCoverage: mean(perFixture.map((p) => p.covered / p.of)),
    allFacts: share((p) => p.covered === p.of),
    overLimit: answered.length ? answered.filter((r) => r.summary!.endsWith("…")).length / answered.length : null,
    withUnsupported: share((p) => p.unsupported.length > 0),
    latency: { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
    meanInputTokens: mean(mine.flatMap((r) => (r.usage ? [r.usage.inputTokens] : []))),
    meanOutputTokens: mean(mine.flatMap((r) => (r.usage ? [r.usage.outputTokens] : []))),
    costPerSummary: priced ? mean(costs as number[]) : null,
    perFixture,
  };
}
