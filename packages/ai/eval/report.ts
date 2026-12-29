import { CLASSIFIED_TYPES } from "@clearbox/shared";
import type { PromptVariant } from "../src/classify/prompt";
import type { Metrics } from "./metrics";

export interface ReportInput {
  date: string;
  model: string;
  effort: string;
  threshold: number;
  pricesConfigured: boolean;
  runs: { variant: PromptVariant; metrics: Metrics }[];
}

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 1000) / 10}%`);
const ms = (v: number | null) => (v === null ? "–" : `${(v / 1000).toFixed(1)} s`);
const usd = (v: number | null, digits = 5) => (v === null ? "not priced" : `$${v.toFixed(digits)}`);
const int = (v: number) => v.toLocaleString("en-US");
const VARIANT_NAME: Record<PromptVariant, string> = {
  base: "Current prompt",
  examples: "Longer prompt with examples (cacheable)",
};

function variantSection({ variant, metrics: m }: ReportInput["runs"][number]): string {
  const lines = [
    `## ${VARIANT_NAME[variant]}`,
    "",
    `${m.answered} of ${m.fixtures} threads answered.` +
      (Object.keys(m.failures).length ? ` No usable answer: ${Object.entries(m.failures).map(([k, v]) => `${k} ${v}`).join(", ")}.` : ""),
    "",
    "| Measure | Result |",
    "| --- | --- |",
    `| Type and expectation both right | ${pct(m.accuracy)} |`,
    `| Type | ${pct(m.typeAccuracy)} |`,
    `| Who writes next (response expectation) | ${pct(m.expectationAccuracy)} |`,
    `| Status after detectStatus | ${pct(m.statusAccuracy.rate)} (${m.statusAccuracy.correct} of ${m.statusAccuracy.of}) |`,
    `| Priority level | ${pct(m.priorityAgreement.rate)} (${m.priorityAgreement.correct} of ${m.priorityAgreement.of}) |`,
    `| Action items found | ${pct(m.actionItems.recall)} (${m.actionItems.covered} of ${m.actionItems.of}; ${m.actionItems.extra} beyond the labels) |`,
    `| Meeting start, to the minute | ${m.meetings.start} of ${m.meetings.of} |`,
    `| Meeting end, to the minute | ${m.meetings.end} of ${m.meetings.endOf} |`,
    `| Meeting change (invite, reschedule…) | ${m.meetings.change} of ${m.meetings.changeOf} |`,
    `| Unsure at ${m.unsure.threshold} | ${pct(m.unsure.rate)}, with ${pct(m.unsure.accuracyWhenSure)} right when sure |`,
    `| Latency p50 / p95 / max | ${ms(m.latencyMs.p50)} / ${ms(m.latencyMs.p95)} / ${ms(m.latencyMs.max)} |`,
    `| Tokens in (cached) / out (reasoning) | ${int(m.tokens.input)} (${int(m.tokens.cached)}, ${pct(m.tokens.cachedShare)}) / ${int(m.tokens.output)} (${int(m.tokens.reasoning)}) |`,
    `| Cost per email | ${usd(m.cost.perEmailUsd)} (run total ${usd(m.cost.totalUsd, 4)}) |`,
    "",
    "### Per type",
    "",
    "| Type | Threads | Precision | Recall |",
    "| --- | --- | --- | --- |",
    ...CLASSIFIED_TYPES.map((t) => `| ${t} | ${m.perType[t].support} | ${pct(m.perType[t].precision)} | ${pct(m.perType[t].recall)} |`),
    "",
    "### Confusion matrix (rows: label, columns: answer)",
    "",
    `| | ${[...CLASSIFIED_TYPES, "no answer"].join(" | ")} |`,
    `| --- | ${[...CLASSIFIED_TYPES, "x"].map(() => "---").join(" | ")} |`,
    ...CLASSIFIED_TYPES.map(
      (t) => `| **${t}** | ${[...CLASSIFIED_TYPES, "no_answer" as const].map((c) => m.confusion[t][c] || "·").join(" | ")} |`,
    ),
    "",
    "### Unsure threshold",
    "",
    "| Threshold | Unsure | Right when sure |",
    "| --- | --- | --- |",
    ...m.thresholds.map((t) => `| ${t.threshold} | ${pct(t.unsureRate)} | ${pct(t.accuracyWhenSure)} |`),
    "",
  ];
  return lines.join("\n");
}

/** The lowest threshold whose sure answers are at least 90% right, so as few threads as possible ask. */
export function suggestThreshold(m: Metrics): number | null {
  const ok = m.thresholds.find((t) => t.accuracyWhenSure !== null && t.accuracyWhenSure >= 0.9);
  return ok?.threshold ?? null;
}

/** The report (design §10). Fixture ids and numbers only, never email text. */
export function renderReport(r: ReportInput): string {
  const base = r.runs.find((x) => x.variant === "base");
  const examples = r.runs.find((x) => x.variant === "examples");
  const advice: string[] = [];
  if (base && examples) {
    const gain = (examples.metrics.accuracy ?? 0) - (base.metrics.accuracy ?? 0);
    const cost = base.metrics.cost.perEmailUsd !== null && examples.metrics.cost.perEmailUsd !== null
      ? ` Cost per email goes from ${usd(base.metrics.cost.perEmailUsd)} to ${usd(examples.metrics.cost.perEmailUsd)}.`
      : "";
    advice.push(
      gain > 0.02
        ? `- **Prompt:** the longer prompt is ${pct(gain)} more accurate. Consider switching.${cost}`
        : `- **Prompt:** the longer prompt isn't clearly more accurate (${pct(gain)}). Keep the current one.${cost}`,
    );
  }
  const main = base ?? r.runs[0];
  if (main) {
    const t = suggestThreshold(main.metrics);
    advice.push(
      t === null
        ? `- **AI_UNSURE_THRESHOLD:** no threshold from 0.5 to 0.8 reaches 90% right when sure. Look at the confusion matrix before relying on AI types.`
        : `- **AI_UNSURE_THRESHOLD:** ${t} is the lowest value with at least 90% right when sure (now ${r.threshold}).`,
    );
  }
  if (!r.pricesConfigured) advice.push("- **Cost:** set `AI_PRICES_JSON` from OpenAI's pricing page to see dollars per email.");

  return [
    `# Classification eval, ${r.date}`,
    "",
    `Model \`${r.model}\`, reasoning effort \`${r.effort}\`. Fictional fixtures only; this report holds fixture ids and numbers, never email text.`,
    "",
    ...r.runs.map(variantSection),
    "## Recommendation",
    "",
    ...advice,
    "",
    "Nothing changes without your OK.",
    "",
  ].join("\n");
}
