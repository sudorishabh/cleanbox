import { createHash } from "node:crypto";
import { costOf, type AiConfig } from "../src/config";
import { summarizeThread, type FeatureSettings } from "../src/features/features";
import { LlmError, type LlmProvider } from "../src/provider";
import type { SummaryResult } from "./summary-metrics";
import { threadOf, type SummaryFixture } from "./summary-fixtures";

/** A model setup under test, e.g. { name: "gpt-6-luna (low)", model, effort }. */
export interface Arm extends FeatureSettings {
  name: string;
}

export interface SummaryEvalOptions {
  provider: LlmProvider;
  arms: Arm[];
  fixtures: SummaryFixture[];
  prices: AiConfig["prices"];
  concurrency?: number;
  onResult?: (done: number, total: number) => void;
  sleep?: (ms: number) => Promise<void>;
}

const EVAL_READER = { name: "Alex Morgan", timeZone: "UTC" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Summarizes every fixture once per arm; rate limits wait and retry up to 3 times. */
export async function evaluateSummaries(o: SummaryEvalOptions): Promise<SummaryResult[]> {
  const sleep = o.sleep ?? wait;
  const tasks = o.arms.flatMap((arm) => o.fixtures.map((fixture) => ({ arm, fixture })));
  const results: SummaryResult[] = new Array(tasks.length);
  let next = 0;
  let done = 0;

  async function runOne({ arm, fixture }: (typeof tasks)[number]): Promise<SummaryResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await summarizeThread(o.provider, { model: arm.model, effort: arm.effort }, EVAL_READER, threadOf(fixture));
        return {
          id: fixture.id,
          arm: arm.name,
          outcome: r.ok ? "answered" : r.reason,
          ...(r.ok ? { summary: r.output } : {}),
          usage: r.call.usage,
          latencyMs: r.call.latencyMs,
          costUsd: costOf(o.prices, r.call.model, r.call.usage),
        };
      } catch (error) {
        if (error instanceof LlmError && error.code === "rate_limited" && attempt < 3) {
          await sleep(error.retryAfterMs ?? 20_000);
          continue;
        }
        if (error instanceof LlmError) return { id: fixture.id, arm: arm.name, outcome: `error:${error.code}` };
        throw error;
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(o.concurrency ?? 4, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await runOne(tasks[i]!);
        o.onResult?.(++done, tasks.length);
      }
    }),
  );
  return results;
}

/** Which arm is A and which is B for each fixture. */
export type SideBySideKey = Record<string, { A: string; B: string }>;

/**
 * The review sheet (design §10): each thread's key facts and its two summaries in an order
 * fixed by `seed` but unrelated to the model, so you can pick without knowing which is which.
 */
export function sideBySide(fixtures: SummaryFixture[], results: SummaryResult[], arms: [string, string], seed: string) {
  const key: SideBySideKey = {};
  const lines = [
    "# Summary side-by-side",
    "",
    "For each thread, read the two summaries and mark the better one with an x: `[x] A`, `[x] B` or `[x] Same`.",
    "Judge what a busy person needs: the decision or open question first, the final dates and amounts, nothing invented.",
    "The full thread is in `packages/ai/eval/summary-fixtures/<id>.json`. When you're done, run:",
    "",
    "```sh",
    "pnpm --filter @clearbox/ai eval:summary --tally <this file>",
    "```",
    "",
  ];
  for (const f of fixtures) {
    const swap = createHash("sha256").update(`${seed}:${f.id}`).digest()[0]! % 2 === 1;
    const [a, b] = swap ? [arms[1], arms[0]] : arms;
    key[f.id] = { A: a, B: b };
    const text = (arm: string) => results.find((r) => r.id === f.id && r.arm === arm)?.summary ?? "(no summary)";
    lines.push(`## ${f.id}`, "", `Subject: ${f.subject}`, "", "Key facts:");
    for (const k of f.key_facts) lines.push(`- ${k.fact}`);
    lines.push("", `**A.** ${text(a)}`, "", `**B.** ${text(b)}`, "", `Pick (${f.id}): [ ] A  [ ] B  [ ] Same`, "");
  }
  return { markdown: lines.join("\n"), key };
}

export interface Tally {
  wins: Record<string, number>;
  same: number;
  unmarked: string[];
  /** Lines with more than one box ticked. */
  unclear: string[];
}

/** Counts the picks in a marked-up sheet. */
export function tally(markdown: string, key: SideBySideKey): Tally {
  const arms = [...new Set(Object.values(key).flatMap((k) => [k.A, k.B]))];
  const out: Tally = { wins: Object.fromEntries(arms.map((a) => [a, 0])), same: 0, unmarked: [], unclear: [] };
  const picks = new Map<string, string>();
  for (const m of markdown.matchAll(/^Pick \(([a-z0-9-]+)\):(.*)$/gm)) picks.set(m[1]!, m[2]!);
  for (const [id, k] of Object.entries(key)) {
    const line = picks.get(id);
    const ticked = line ? [...line.matchAll(/\[[xX]\]\s*(A|B|Same)/g)].map((m) => m[1]) : [];
    if (ticked.length === 0) out.unmarked.push(id);
    else if (ticked.length > 1) out.unclear.push(id);
    else if (ticked[0] === "Same") out.same++;
    else out.wins[ticked[0] === "A" ? k.A : k.B]!++;
  }
  return out;
}
