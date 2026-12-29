import { AI_EFFORTS, AI_MODELS, type AiEffort, type AiModel } from "@clearbox/shared";
import { z } from "zod";

/** US dollars per million tokens, copied from OpenAI's pricing page. */
export interface ModelPrice {
  input: number;
  cachedInput: number;
  output: number;
}

export interface AiConfig {
  /** Off without OPENAI_API_KEY: rules and signals sort mail, and the rest is Unsure. */
  enabled: boolean;
  apiKey?: string;
  project?: string;
  fast: { model: AiModel; effort: AiEffort };
  search: { model: AiModel; effort: AiEffort };
  strong: { model: AiModel; effort: AiEffort };
  prices: Partial<Record<AiModel, ModelPrice>>;
  unsureThreshold: number;
  /** Input plus output tokens per user per UTC day; undefined means no cap. */
  dailyTokenLimitPerUser?: number;
  classifyMaxPerMinute: number;
  classifyMaxPerMinutePerUser: number;
}

const blankToUndefined = (v: unknown) => (v === "" ? undefined : v);
const model = (fallback: AiModel) =>
  z.preprocess(
    blankToUndefined,
    z.enum(AI_MODELS, { error: `must be one of ${AI_MODELS.join(", ")}` }).default(fallback),
  );
const effort = (fallback: AiEffort) => z.preprocess(blankToUndefined, z.enum(AI_EFFORTS).default(fallback));
const positiveInt = () => z.coerce.number().int().positive();
const countOr = (fallback: number) => z.preprocess(blankToUndefined, positiveInt().default(fallback));
const optionalCount = z.preprocess(blankToUndefined, positiveInt().optional());

const Price = z.object({ input: z.number().min(0), cached_input: z.number().min(0), output: z.number().min(0) });
const Prices = z.partialRecord(z.enum(AI_MODELS), Price);

const AiEnv = z.object({
  OPENAI_API_KEY: z.preprocess(blankToUndefined, z.string().min(20).optional()),
  OPENAI_PROJECT_ID: z.preprocess(blankToUndefined, z.string().optional()),
  AI_MODEL_FAST: model("gpt-6-luna"),
  AI_EFFORT_FAST: effort("low"),
  AI_MODEL_SEARCH: model("gpt-6-luna"),
  AI_EFFORT_SEARCH: effort("none"),
  AI_MODEL_STRONG: model("gpt-6.1-sol"),
  AI_EFFORT_STRONG: effort("low"),
  AI_PRICES_JSON: z.preprocess(blankToUndefined, z.string().optional()),
  AI_UNSURE_THRESHOLD: z.preprocess(blankToUndefined, z.coerce.number().min(0).max(1).default(0.6)),
  AI_DAILY_TOKEN_LIMIT_PER_USER: optionalCount,
  AI_CLASSIFY_MAX_PER_MINUTE: countOr(60),
  AI_CLASSIFY_MAX_PER_MINUTE_PER_USER: countOr(20),
});

/**
 * Reads the AI settings (design §15). Names bad variables without echoing values, so a
 * pasted key never lands in a log. An unknown model id fails here rather than costing
 * more later.
 */
export function loadAiConfig(source: Record<string, string | undefined> = process.env): AiConfig {
  const parsed = AiEnv.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid AI settings:\n${problems}`);
  }
  const e = parsed.data;

  let prices: AiConfig["prices"] = {};
  if (e.AI_PRICES_JSON) {
    let raw: unknown;
    try {
      raw = JSON.parse(e.AI_PRICES_JSON);
    } catch {
      throw new Error("Invalid AI settings:\n  AI_PRICES_JSON: not valid JSON");
    }
    const p = Prices.safeParse(raw);
    if (!p.success) {
      throw new Error(
        'Invalid AI settings:\n  AI_PRICES_JSON: expected {"<model>": {"input": n, "cached_input": n, "output": n}}',
      );
    }
    prices = Object.fromEntries(
      Object.entries(p.data).map(([m, v]) => [m, { input: v.input, cachedInput: v.cached_input, output: v.output }]),
    );
  }

  if (e.AI_CLASSIFY_MAX_PER_MINUTE_PER_USER > e.AI_CLASSIFY_MAX_PER_MINUTE) {
    throw new Error("Invalid AI settings:\n  AI_CLASSIFY_MAX_PER_MINUTE_PER_USER: can't exceed AI_CLASSIFY_MAX_PER_MINUTE");
  }

  return {
    enabled: Boolean(e.OPENAI_API_KEY),
    apiKey: e.OPENAI_API_KEY,
    project: e.OPENAI_PROJECT_ID,
    fast: { model: e.AI_MODEL_FAST, effort: e.AI_EFFORT_FAST },
    search: { model: e.AI_MODEL_SEARCH, effort: e.AI_EFFORT_SEARCH },
    strong: { model: e.AI_MODEL_STRONG, effort: e.AI_EFFORT_STRONG },
    prices,
    unsureThreshold: e.AI_UNSURE_THRESHOLD,
    dailyTokenLimitPerUser: e.AI_DAILY_TOKEN_LIMIT_PER_USER,
    classifyMaxPerMinute: e.AI_CLASSIFY_MAX_PER_MINUTE,
    classifyMaxPerMinutePerUser: e.AI_CLASSIFY_MAX_PER_MINUTE_PER_USER,
  };
}

/** Dollars for one call's usage; null when the model's price isn't configured. */
export function costOf(
  prices: AiConfig["prices"],
  m: string,
  usage: { inputTokens: number; cachedTokens: number; outputTokens: number },
): number | null {
  const p = prices[m as AiModel];
  if (!p) return null;
  const uncached = Math.max(0, usage.inputTokens - usage.cachedTokens);
  return (uncached * p.input + usage.cachedTokens * p.cachedInput + usage.outputTokens * p.output) / 1_000_000;
}
