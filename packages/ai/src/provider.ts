import type { AiEffort, AiModel } from "@clearbox/shared";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { ForbiddenOpenAiRequest, responsesOnlyFetch } from "./responses-only-fetch";

/** Matches ai_usage.feature. */
export type AiFeature = "classify" | "summary" | "smart_replies" | "draft" | "rewrite" | "search" | "briefing" | "nudge";

export interface LlmUsage {
  inputTokens: number;
  cachedTokens: number;
  /** Includes reasoning tokens. */
  outputTokens: number;
  reasoningTokens: number;
}

/** One self-contained request for JSON that fits `schema`. */
export interface StructuredRequest<T> {
  feature: AiFeature;
  model: AiModel;
  effort: AiEffort;
  /** The static prompt, sent first and byte-identical across calls so it can be cached. */
  instructions: string;
  /** User messages, most stable first (design §5, prompt order). */
  input: string[];
  schema: z.ZodType<T>;
  schemaName: string;
  maxOutputTokens: number;
}

interface Answered {
  /** OpenAI's response id, safe to log for support. */
  responseId: string;
  model: string;
  usage: LlmUsage;
  latencyMs: number;
}

/**
 * A refusal, a cut-off answer, or JSON that doesn't fit the schema is an answer, not an
 * error: it's billed, and it's never retried in a loop (design §5).
 */
export type StructuredResult<T> =
  | (Answered & { ok: true; output: T })
  | (Answered & { ok: false; reason: "refusal" | "incomplete" | "invalid_output" });

export type LlmErrorCode = "rate_limited" | "auth" | "blocked" | "bad_request" | "unavailable";

/** A call that got no usable answer. Messages hold codes and statuses, never content. */
export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    readonly retryAfterMs?: number,
    readonly status?: number,
  ) {
    super(`OpenAI call failed: ${code}${status ? ` (${status})` : ""}`);
    this.name = "LlmError";
  }
}

/** The only way the rest of Clearbox talks to a model. Tests use a fake. */
export interface LlmProvider {
  structured<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>>;
}

export interface OpenAiOptions {
  apiKey: string;
  project?: string;
  baseURL?: string;
  /** For tests: what the guard passes allowed requests on to. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

function retryAfterMs(headers: Headers | undefined): number | undefined {
  const ms = Number(headers?.get("retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const s = Number(headers?.get("retry-after"));
  return Number.isFinite(s) && s > 0 ? s * 1000 : undefined;
}

function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  const cause = (error as { cause?: unknown })?.cause;
  if (error instanceof ForbiddenOpenAiRequest || cause instanceof ForbiddenOpenAiRequest) return new LlmError("blocked");
  if (error instanceof OpenAI.APIError && typeof error.status === "number") {
    const s = error.status;
    if (s === 429) return new LlmError("rate_limited", retryAfterMs(error.headers), s);
    if (s === 401 || s === 403) return new LlmError("auth", undefined, s);
    if (s === 400 || s === 404 || s === 422) return new LlmError("bad_request", undefined, s);
    return new LlmError("unavailable", retryAfterMs(error.headers), s);
  }
  return new LlmError("unavailable");
}

/**
 * The OpenAI adapter (design §5): Responses API only, `store: false` on every request,
 * set here where callers can't change it. Retries are the job queue's, so the client
 * makes none of its own.
 */
export function createOpenAiProvider(options: OpenAiOptions): LlmProvider {
  const baseURL = options.baseURL ?? DEFAULT_BASE_URL;
  const client = new OpenAI({
    apiKey: options.apiKey,
    project: options.project ?? null,
    organization: null,
    baseURL,
    fetch: responsesOnlyFetch(options.fetch ?? fetch, baseURL),
    maxRetries: 0,
    timeout: options.timeoutMs ?? 60_000,
  });

  return {
    async structured<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>> {
      const started = performance.now();
      let response: OpenAI.Responses.Response;
      try {
        response = await client.responses.create({
          model: request.model,
          store: false,
          reasoning: { effort: request.effort },
          prompt_cache_key: request.feature,
          input: [
            { role: "developer", content: request.instructions },
            ...request.input.map((content) => ({ role: "user" as const, content })),
          ],
          text: { format: zodTextFormat(request.schema, request.schemaName) },
          max_output_tokens: request.maxOutputTokens,
        });
      } catch (error) {
        throw toLlmError(error);
      }
      const u = response.usage;
      const answered: Answered = {
        responseId: response.id,
        model: response.model,
        latencyMs: Math.round(performance.now() - started),
        usage: {
          inputTokens: u?.input_tokens ?? 0,
          cachedTokens: u?.input_tokens_details?.cached_tokens ?? 0,
          outputTokens: u?.output_tokens ?? 0,
          reasoningTokens: u?.output_tokens_details?.reasoning_tokens ?? 0,
        },
      };

      const parts = response.output.flatMap((item) => (item.type === "message" ? item.content : []));
      if (parts.some((p) => p.type === "refusal")) return { ...answered, ok: false, reason: "refusal" };
      if (response.status === "incomplete") return { ...answered, ok: false, reason: "incomplete" };

      const text = parts.map((p) => (p.type === "output_text" ? p.text : "")).join("");
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return { ...answered, ok: false, reason: "invalid_output" };
      }
      const parsed = request.schema.safeParse(json);
      return parsed.success
        ? { ...answered, ok: true, output: parsed.data }
        : { ...answered, ok: false, reason: "invalid_output" };
    },
  };
}
