import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createOpenAiProvider, LlmError, type StructuredRequest } from "./provider";
import { ForbiddenOpenAiRequest } from "./responses-only-fetch";

const Answer = z.object({ label: z.string() });
const request: StructuredRequest<z.infer<typeof Answer>> = {
  feature: "classify",
  model: "gpt-6-luna",
  effort: "low",
  instructions: "STATIC PROMPT",
  input: ["user context", "the email"],
  schema: Answer,
  schemaName: "answer",
  maxOutputTokens: 500,
};

type Part = { type: "output_text"; text: string; annotations: [] } | { type: "refusal"; refusal: string };

function responseBody(parts: Part[], status = "completed") {
  return {
    id: "resp_123",
    object: "response",
    created_at: 1,
    status,
    model: "gpt-6-luna",
    output: [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: parts }],
    usage: {
      input_tokens: 1200,
      input_tokens_details: { cached_tokens: 1024, cache_write_tokens: 0 },
      output_tokens: 300,
      output_tokens_details: { reasoning_tokens: 180 },
      total_tokens: 1500,
    },
  };
}

function fakeFetch(reply: () => Response) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const f: typeof fetch = async (input, init) => {
    calls.push({ url: String(input instanceof Request ? input.url : input), body: JSON.parse(String(init?.body)) });
    return reply();
  };
  return { f, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const provider = (f: typeof fetch) => createOpenAiProvider({ apiKey: "sk-test-0000000000000000", fetch: f });

describe("createOpenAiProvider", () => {
  it("sends one unstored Responses request with the static prompt first", async () => {
    const { f, calls } = fakeFetch(() => json(responseBody([{ type: "output_text", text: '{"label":"task"}', annotations: [] }])));
    const result = await provider(f).structured(request);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/responses");
    const body = calls[0]!.body;
    expect(body.store).toBe(false);
    expect(body.prompt_cache_key).toBe("classify");
    expect(body.reasoning).toEqual({ effort: "low" });
    expect(body.max_output_tokens).toBe(500);
    expect(body.input).toEqual([
      { role: "developer", content: "STATIC PROMPT" },
      { role: "user", content: "user context" },
      { role: "user", content: "the email" },
    ]);
    expect((body.text as { format: { type: string; strict: boolean } }).format).toMatchObject({ type: "json_schema", strict: true });

    expect(result).toMatchObject({
      ok: true,
      output: { label: "task" },
      responseId: "resp_123",
      usage: { inputTokens: 1200, cachedTokens: 1024, outputTokens: 300, reasoningTokens: 180 },
    });
  });

  it("reports a refusal, a cut-off answer and bad JSON as answers, not errors", async () => {
    const refusal = fakeFetch(() => json(responseBody([{ type: "refusal", refusal: "no" }])));
    expect(await provider(refusal.f).structured(request)).toMatchObject({ ok: false, reason: "refusal" });

    const cut = fakeFetch(() => json(responseBody([{ type: "output_text", text: '{"lab', annotations: [] }], "incomplete")));
    expect(await provider(cut.f).structured(request)).toMatchObject({ ok: false, reason: "incomplete" });

    const wrong = fakeFetch(() => json(responseBody([{ type: "output_text", text: '{"other":1}', annotations: [] }])));
    expect(await provider(wrong.f).structured(request)).toMatchObject({ ok: false, reason: "invalid_output" });
  });

  it("turns a 429 into rate_limited with the wait, and makes no retries of its own", async () => {
    const { f, calls } = fakeFetch(() => json({ error: { message: "slow down" } }, 429, { "retry-after": "7" }));
    const error = await provider(f).structured(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect(error).toMatchObject({ code: "rate_limited", retryAfterMs: 7000 });
    expect(calls).toHaveLength(1);
  });

  it("maps auth failures and server errors, without content in the message", async () => {
    const auth = fakeFetch(() => json({ error: { message: "bad key" } }, 401));
    await expect(provider(auth.f).structured(request)).rejects.toMatchObject({ code: "auth", message: "OpenAI call failed: auth (401)" });
    const down = fakeFetch(() => json({ error: { message: "oops" } }, 503));
    await expect(provider(down.f).structured(request)).rejects.toMatchObject({ code: "unavailable" });
  });

  it("reports a request the guard refuses as blocked", async () => {
    // The guard throws before the request leaves; the SDK wraps that as a connection error.
    const f: typeof fetch = async () => {
      throw new ForbiddenOpenAiRequest("store must be false");
    };
    await expect(provider(f).structured(request)).rejects.toMatchObject({ code: "blocked" });
  });
});
