import {
  checkClassification,
  ClassificationWire,
  type AiEffort,
  type AiModel,
  type ClassificationOutput,
} from "@clearbox/shared";
import type { LlmProvider, LlmUsage } from "../provider";
import {
  buildEmailBlock,
  buildUserContext,
  type ClassifyThreadInput,
  type CorrectionExample,
  type UserContext,
} from "./input";
import { classifyPrompt, type PromptVariant } from "./prompt";

/** Room for reasoning tokens plus the JSON (design §5). */
export const CLASSIFY_MAX_OUTPUT_TOKENS = 2_000;

export interface ClassifySettings {
  model: AiModel;
  effort: AiEffort;
  variant?: PromptVariant;
}

/** What every call reports, answered or not: for ai_usage and the eval. */
export interface CallInfo {
  model: AiModel;
  usage: LlmUsage;
  latencyMs: number;
  responseId: string;
}

export type AiClassification =
  | { ok: true; output: ClassificationOutput; call: CallInfo }
  /** Treated as Unsure. Never retried in a loop. */
  | { ok: false; reason: "refusal" | "incomplete" | "invalid_output"; call: CallInfo };

/**
 * Asks the model to classify one thread. Prompt order is fixed for caching: the static
 * rules, then the user's context and corrections, then the email. Transport failures
 * (rate limits, outages) are thrown as LlmError for the queue to retry.
 */
export async function classifyWithAi(
  provider: LlmProvider,
  settings: ClassifySettings,
  user: UserContext,
  corrections: CorrectionExample[],
  thread: ClassifyThreadInput,
): Promise<AiClassification> {
  const result = await provider.structured({
    feature: "classify",
    model: settings.model,
    effort: settings.effort,
    instructions: classifyPrompt(settings.variant),
    input: [buildUserContext(user, corrections), buildEmailBlock(thread, user.addresses)],
    schema: ClassificationWire,
    schemaName: "classification",
    maxOutputTokens: CLASSIFY_MAX_OUTPUT_TOKENS,
  });
  const call: CallInfo = {
    model: settings.model,
    usage: result.usage,
    latencyMs: result.latencyMs,
    responseId: result.responseId,
  };
  if (!result.ok) return { ok: false, reason: result.reason, call };
  const output = checkClassification(result.output);
  return output ? { ok: true, output, call } : { ok: false, reason: "invalid_output", call };
}
