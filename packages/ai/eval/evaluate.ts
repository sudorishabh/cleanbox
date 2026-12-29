import { classifyWithAi, type ClassifySettings } from "../src/classify/classify";
import type { PromptVariant } from "../src/classify/prompt";
import { costOf, type AiConfig } from "../src/config";
import { LlmError, type LlmProvider } from "../src/provider";
import { EVAL_USER, type EvalFixture } from "./fixtures";
import type { FixtureResult } from "./metrics";

export interface EvaluateOptions {
  provider: LlmProvider;
  settings: Omit<ClassifySettings, "variant">;
  variants: PromptVariant[];
  fixtures: EvalFixture[];
  prices: AiConfig["prices"];
  concurrency?: number;
  /** Called after each call, for a progress line. */
  onResult?: (done: number, total: number) => void;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs every fixture through the classifier once per prompt variant. */
export async function evaluate(o: EvaluateOptions): Promise<FixtureResult[]> {
  const sleep = o.sleep ?? wait;
  const tasks = o.variants.flatMap((variant) => o.fixtures.map((fixture) => ({ variant, fixture })));
  const results: FixtureResult[] = new Array(tasks.length);
  let next = 0;
  let done = 0;

  async function runOne({ variant, fixture }: (typeof tasks)[number]): Promise<FixtureResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await classifyWithAi(
          o.provider,
          { ...o.settings, variant },
          { ...EVAL_USER, today: new Date(fixture.now) },
          [],
          { subject: fixture.subject, messages: fixture.messages.map((m) => ({ ...m, sentAt: new Date(m.sentAt) })) },
        );
        return {
          id: fixture.id,
          variant,
          outcome: r.ok ? "answered" : r.reason,
          ...(r.ok ? { predicted: r.output } : {}),
          usage: r.call.usage,
          latencyMs: r.call.latencyMs,
          costUsd: costOf(o.prices, r.call.model, r.call.usage),
        };
      } catch (error) {
        if (error instanceof LlmError && error.code === "rate_limited" && attempt < 3) {
          await sleep(error.retryAfterMs ?? 20_000);
          continue;
        }
        if (error instanceof LlmError) return { id: fixture.id, variant, outcome: `error:${error.code}` };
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

/** What's kept on disk: labels, confidence, times and counts. The model's own wording (reasons, items) can echo the email, so it's left out. */
export function forReport(r: FixtureResult) {
  const p = r.predicted;
  return {
    id: r.id,
    variant: r.variant,
    outcome: r.outcome,
    ...(p
      ? {
          type: p.type,
          response_expectation: p.response_expectation,
          priority: p.priority.level,
          confidence: p.confidence,
          action_items: p.action_items.length,
          meeting: p.meeting && { start: p.meeting.start, end: p.meeting.end, change: p.meeting.change },
        }
      : {}),
    usage: r.usage,
    latencyMs: r.latencyMs,
    costUsd: r.costUsd,
  };
}
