import type { SummaryMetrics } from "./summary-metrics";
import type { Tally } from "./summary-run";

export interface SummaryReportInput {
  date: string;
  /** The current summary model first, then the challenger. */
  runs: [SummaryMetrics, SummaryMetrics];
  pricesConfigured: boolean;
  sideBySideFile: string;
}

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 1000) / 10}%`);
const ms = (v: number | null) => (v === null ? "–" : `${(v / 1000).toFixed(1)} s`);
const usd = (v: number | null) => (v === null ? "not priced" : `$${v.toFixed(5)}`);
const num = (v: number | null) => (v === null ? "–" : Math.round(v).toLocaleString("en-US"));

/** How much better the challenger's fact coverage must be before switching is worth it. */
export const COVERAGE_MARGIN = 0.05;

function table(runs: SummaryMetrics[]): string[] {
  const row = (label: string, f: (m: SummaryMetrics) => string) => `| ${label} | ${runs.map(f).join(" | ")} |`;
  return [
    `| Measure | ${runs.map((m) => `\`${m.arm}\``).join(" | ")} |`,
    `| --- | ${runs.map(() => "---").join(" | ")} |`,
    row("Answered", (m) => `${m.answered} of ${m.total}`),
    row("Key facts present (mean)", (m) => pct(m.factCoverage)),
    row("Every key fact present", (m) => pct(m.allFacts)),
    row("Cut at 70 words", (m) => pct(m.overLimit)),
    row("Name, date or number not in the thread", (m) => pct(m.withUnsupported)),
    row("Latency p50 / p95", (m) => `${ms(m.latency.p50)} / ${ms(m.latency.p95)}`),
    row("Tokens in / out (mean)", (m) => `${num(m.meanInputTokens)} / ${num(m.meanOutputTokens)}`),
    row("Cost per summary", (m) => usd(m.costPerSummary)),
  ];
}

function perFixture(runs: SummaryMetrics[]): string[] {
  const ids = [...new Set(runs.flatMap((m) => m.perFixture.map((p) => p.id)))].sort();
  const cell = (m: SummaryMetrics, id: string) => {
    const p = m.perFixture.find((x) => x.id === id);
    if (!p) return "no answer";
    return `${p.covered}/${p.of}${p.unsupported.length ? ` (check: ${p.unsupported.join(", ")})` : ""}`;
  };
  return [
    `| Thread | ${runs.map((m) => `\`${m.arm}\``).join(" | ")} |`,
    `| --- | ${runs.map(() => "---").join(" | ")} |`,
    ...ids.map((id) => `| ${id} | ${runs.map((m) => cell(m, id)).join(" | ")} |`),
  ];
}

/** The automatic recommendation; your picks in the side-by-side sheet have the last word. */
export function summaryAdvice(current: SummaryMetrics, challenger: SummaryMetrics, picks?: Tally): string {
  const gain = (challenger.factCoverage ?? 0) - (current.factCoverage ?? 0);
  const moreInvented = (challenger.withUnsupported ?? 0) > (current.withUnsupported ?? 0);
  const preferred = picks ? (picks.wins[challenger.arm] ?? 0) > (picks.wins[current.arm] ?? 0) : null;
  if (gain >= COVERAGE_MARGIN && !moreInvented && preferred !== false) {
    return `Move summaries to \`${challenger.arm}\`: it keeps ${pct(gain)} more of the key facts${preferred ? " and you preferred it" : ""}.`;
  }
  if (preferred) return `You preferred \`${challenger.arm}\`, but its fact coverage is only ${pct(gain)} higher. Weigh that against its cost.`;
  return `Keep summaries on \`${current.arm}\`: \`${challenger.arm}\` isn't clearly better (${pct(gain)} more key facts).`;
}

/** The report: numbers and fixture ids; the summaries themselves are only in the side-by-side sheet. */
export function renderSummaryReport(r: SummaryReportInput): string {
  const [current, challenger] = r.runs;
  const advice = [`- **Model:** ${summaryAdvice(current, challenger)}`];
  advice.push(`- **Your picks:** mark \`${r.sideBySideFile}\` and run \`pnpm --filter @clearbox/ai eval:summary --tally ${r.sideBySideFile}\` to add them.`);
  if (!r.pricesConfigured) advice.push("- **Cost:** set `AI_PRICES_JSON` from OpenAI's pricing page to see dollars per summary.");
  return [
    `# Summary eval, ${r.date}`,
    "",
    "Each fictional thread summarized by both setups, in at most 3 sentences and 70 words. A key fact counts when one of its spellings appears.",
    'The "not in the thread" check is automatic and can flag a harmless word; the terms are listed per thread below.',
    "",
    "## Results",
    "",
    ...table(r.runs),
    "",
    "## Per thread (key facts present)",
    "",
    ...perFixture(r.runs),
    "",
    "## Recommendation",
    "",
    ...advice,
    "",
    "Nothing changes without your OK.",
    "",
  ].join("\n");
}
