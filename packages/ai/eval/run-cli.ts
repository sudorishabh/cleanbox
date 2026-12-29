/**
 * The classification eval (design §10): `pnpm --filter @clearbox/ai eval`.
 *
 * It makes real, billed calls to OpenAI with your key, so it never runs in CI. Every call
 * uses store: false through the same provider as the app.
 *
 *   --variant base|examples|both   which prompt to run (default both)
 *   --limit N                      only the first N fixtures, for a cheap smoke test
 *   --concurrency N                calls in flight (default 4)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadAiConfig } from "../src/config";
import type { PromptVariant } from "../src/classify/prompt";
import { createOpenAiProvider } from "../src/provider";
import { evaluate, forReport } from "./evaluate";
import { loadFixtures } from "./fixtures";
import { score } from "./metrics";
import { renderReport } from "./report";

const { values } = parseArgs({
  options: {
    variant: { type: "string", default: "both" },
    limit: { type: "string" },
    concurrency: { type: "string", default: "4" },
  },
});
const variants: PromptVariant[] =
  values.variant === "both" ? ["base", "examples"] : values.variant === "examples" ? ["examples"] : ["base"];

const config = loadAiConfig(process.env);
if (!config.enabled) {
  console.error("Set OPENAI_API_KEY (in .env or the environment) to run the eval. See docs/setup/openai.md.");
  process.exit(1);
}

const all = loadFixtures();
const fixtures = values.limit ? all.slice(0, Number(values.limit)) : all;
const calls = fixtures.length * variants.length;
console.log(`Classification eval: ${fixtures.length} fixtures x ${variants.length} prompt(s) = ${calls} billed calls to ${config.fast.model}.`);

const provider = createOpenAiProvider({ apiKey: config.apiKey!, project: config.project });
const results = await evaluate({
  provider,
  settings: { model: config.fast.model, effort: config.fast.effort },
  variants,
  fixtures,
  prices: config.prices,
  concurrency: Number(values.concurrency),
  onResult: (done, total) => process.stdout.write(`\r  ${done} of ${total}`),
});
process.stdout.write("\n");

const runs = variants.map((variant) => ({
  variant,
  metrics: score(fixtures, results.filter((r) => r.variant === variant), config.unsureThreshold),
}));
const date = new Date().toISOString().slice(0, 10);
const dir = fileURLToPath(new URL("./reports/", import.meta.url));
mkdirSync(dir, { recursive: true });
const name = `${date}-${config.fast.model}`;
writeFileSync(
  `${dir}${name}.md`,
  renderReport({
    date,
    model: config.fast.model,
    effort: config.fast.effort,
    threshold: config.unsureThreshold,
    pricesConfigured: Boolean(config.prices[config.fast.model]),
    runs,
  }),
);
writeFileSync(`${dir}${name}.json`, JSON.stringify({ date, model: config.fast.model, effort: config.fast.effort, results: results.map(forReport) }, null, 2) + "\n");

for (const { variant, metrics } of runs) {
  const p = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
  console.log(`${variant}: ${p(metrics.accuracy)} right (type ${p(metrics.typeAccuracy)}, status ${p(metrics.statusAccuracy.rate)}), unsure ${p(metrics.unsure.rate)}`);
}
console.log(`Report: packages/ai/eval/reports/${name}.md`);
