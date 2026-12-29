/**
 * The summary eval (design §10): `pnpm --filter @clearbox/ai eval:summary`.
 *
 * It summarizes each fictional thread with the current summary model (AI_MODEL_FAST, today
 * gpt-6-luna) and with gpt-6.1-sol, makes real billed calls with your key, and so never runs
 * in CI. Every call uses store: false through the same provider as the app.
 *
 *   --limit N              only the first N fixtures, for a cheap smoke test
 *   --concurrency N        calls in flight (default 4)
 *   --sol-effort E         gpt-6.1-sol's reasoning effort (default AI_EFFORT_STRONG)
 *   --tally FILE           count your picks in a marked side-by-side sheet; no calls
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AI_EFFORTS, type AiEffort } from "@clearbox/shared";
import { loadAiConfig } from "../src/config";
import { createOpenAiProvider } from "../src/provider";
import { scoreSummaries } from "./summary-metrics";
import { loadSummaryFixtures } from "./summary-fixtures";
import { summaryAdvice, renderSummaryReport } from "./summary-report";
import { evaluateSummaries, sideBySide, tally, type Arm, type SideBySideKey } from "./summary-run";

const { values } = parseArgs({
  options: {
    limit: { type: "string" },
    concurrency: { type: "string", default: "4" },
    "sol-effort": { type: "string" },
    tally: { type: "string" },
  },
});
const dir = fileURLToPath(new URL("./reports/", import.meta.url));

/** The sheet path as typed, from the repo root (as printed) or from here (pnpm runs in packages/ai). */
function resolveSheet(path: string): string {
  const fromRoot = fileURLToPath(new URL(`../../../${path}`, import.meta.url));
  return existsSync(path) ? path : fromRoot;
}

if (values.tally) {
  const sheet = resolveSheet(values.tally);
  const keyFile = join(dirname(sheet), basename(sheet).replace(/-side-by-side\.md$/, "-key.json"));
  const resultsFile = keyFile.replace(/-key\.json$/, ".json");
  if (!existsSync(sheet) || !existsSync(keyFile)) {
    console.error(`Expected ${sheet} and its key ${keyFile}, both written by a summary eval run.`);
    process.exit(1);
  }
  const t = tally(readFileSync(sheet, "utf8"), JSON.parse(readFileSync(keyFile, "utf8")) as SideBySideKey);
  console.log(`Picks: ${Object.entries(t.wins).map(([arm, n]) => `${arm} ${n}`).join(", ")}, same ${t.same}.`);
  if (t.unmarked.length) console.log(`Not marked yet: ${t.unmarked.join(", ")}`);
  if (t.unclear.length) console.log(`More than one box ticked: ${t.unclear.join(", ")}`);
  if (existsSync(resultsFile)) {
    const saved = JSON.parse(readFileSync(resultsFile, "utf8")) as { runs: Parameters<typeof summaryAdvice> };
    console.log(`Recommendation: ${summaryAdvice(saved.runs[0], saved.runs[1], t)}`);
  }
  process.exit(0);
}

const config = loadAiConfig(process.env);
if (!config.enabled) {
  console.error("Set OPENAI_API_KEY (in .env or the environment) to run the eval. See docs/setup/openai.md.");
  process.exit(1);
}
const solEffort = (values["sol-effort"] ?? config.strong.effort) as AiEffort;
if (!AI_EFFORTS.includes(solEffort)) {
  console.error(`--sol-effort must be one of ${AI_EFFORTS.join(", ")}.`);
  process.exit(1);
}

const current: Arm = { name: `${config.fast.model} (${config.fast.effort})`, model: config.fast.model, effort: config.fast.effort };
const challenger: Arm = { name: `gpt-6.1-sol (${solEffort})`, model: "gpt-6.1-sol", effort: solEffort };
const all = loadSummaryFixtures();
const fixtures = values.limit ? all.slice(0, Number(values.limit)) : all;
console.log(`Summary eval: ${fixtures.length} threads x 2 setups = ${fixtures.length * 2} billed calls (${current.name} and ${challenger.name}).`);

const results = await evaluateSummaries({
  provider: createOpenAiProvider({ apiKey: config.apiKey!, project: config.project }),
  arms: [current, challenger],
  fixtures,
  prices: config.prices,
  concurrency: Number(values.concurrency),
  onResult: (done, total) => process.stdout.write(`\r  ${done} of ${total}`),
});
process.stdout.write("\n");

const runs = [scoreSummaries(fixtures, results, current.name), scoreSummaries(fixtures, results, challenger.name)] as const;
const date = new Date().toISOString().slice(0, 10);
const name = `${date}-summaries`;
mkdirSync(dir, { recursive: true });
const sheet = sideBySide(fixtures, results, [current.name, challenger.name], name);
const sheetFile = `packages/ai/eval/reports/${name}-side-by-side.md`;
writeFileSync(`${dir}${name}-side-by-side.md`, sheet.markdown);
writeFileSync(`${dir}${name}-key.json`, JSON.stringify(sheet.key, null, 2) + "\n");
writeFileSync(`${dir}${name}.json`, JSON.stringify({ date, runs }, null, 2) + "\n");
writeFileSync(
  `${dir}${name}.md`,
  renderSummaryReport({
    date,
    runs: [runs[0], runs[1]],
    pricesConfigured: Boolean(config.prices[current.model] && config.prices[challenger.model]),
    sideBySideFile: sheetFile,
  }),
);

const p = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
for (const m of runs) console.log(`${m.arm}: key facts ${p(m.factCoverage)}, all facts ${p(m.allFacts)}, unsupported ${p(m.withUnsupported)}`);
console.log(`Report: packages/ai/eval/reports/${name}.md`);
console.log(`Mark your picks in ${sheetFile}, then run with --tally ${sheetFile}`);
