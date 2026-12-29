import type { ClassificationWire } from "@clearbox/shared";
import { describe, expect, it } from "vitest";
import type { LlmProvider, StructuredRequest, StructuredResult } from "../provider";
import { classifyWithAi } from "./classify";
import { CLASSIFY_PROMPT, CLASSIFY_PROMPT_WITH_EXAMPLES } from "./prompt";

const answer: ClassificationWire = {
  type: "task",
  response_expectation: "from_me",
  priority: { level: "high", reasons: ["Asks for approval by Friday"] },
  action_items: [{ text: "Approve the revised scope", due: null }],
  meeting: null,
  reason: "Sofia asks you to approve a scope change.",
  confidence: 0.9,
};
const usage = { inputTokens: 900, cachedTokens: 0, outputTokens: 200, reasoningTokens: 120 };

function fake(result: Partial<StructuredResult<ClassificationWire>>) {
  const requests: StructuredRequest<unknown>[] = [];
  const provider: LlmProvider = {
    async structured<T>(r: StructuredRequest<T>) {
      requests.push(r as StructuredRequest<unknown>);
      return { ok: true, output: answer, responseId: "resp_1", model: "gpt-6-luna", usage, latencyMs: 800, ...result } as StructuredResult<T>;
    },
  };
  return { provider, requests };
}

const user = { name: "Maya", addresses: ["maya@x.com"], timeZone: "UTC", today: new Date("2026-12-28T00:00:00Z"), vipSenders: [] };
const thread = {
  subject: "Scope",
  messages: [
    {
      from: { email: "sofia@y.com" },
      to: [{ email: "maya@x.com" }],
      cc: [],
      sentAt: new Date("2026-12-28T09:00:00Z"),
      fromMe: false,
      text: "Please approve.",
      listUnsubscribe: false,
      hasCalendarPart: false,
    },
  ],
};
const settings = { model: "gpt-6-luna" as const, effort: "low" as const };

describe("classifyWithAi", () => {
  it("sends the static prompt, then the user context, then the email", async () => {
    const { provider, requests } = fake({});
    const result = await classifyWithAi(provider, settings, user, [], thread);
    expect(result).toMatchObject({ ok: true, output: { type: "task" }, call: { model: "gpt-6-luna", usage, responseId: "resp_1" } });
    const r = requests[0]!;
    expect(r).toMatchObject({ feature: "classify", model: "gpt-6-luna", effort: "low", schemaName: "classification", maxOutputTokens: 2000 });
    expect(r.instructions).toBe(CLASSIFY_PROMPT);
    expect(r.input[0]).toMatch(/^<user_context>/);
    expect(r.input[1]).toMatch(/^<email>/);
  });

  it("uses the longer prompt for the examples variant", async () => {
    const { provider, requests } = fake({});
    await classifyWithAi(provider, { ...settings, variant: "examples" }, user, [], thread);
    expect(requests[0]!.instructions).toBe(CLASSIFY_PROMPT_WITH_EXAMPLES);
  });

  it("passes a refusal through, still reporting the call's usage", async () => {
    const { provider } = fake({ ok: false, reason: "refusal" } as Partial<StructuredResult<ClassificationWire>>);
    expect(await classifyWithAi(provider, settings, user, [], thread)).toMatchObject({ ok: false, reason: "refusal", call: { usage } });
  });

  it("treats an answer that fails the full schema as invalid", async () => {
    const { provider } = fake({ output: { ...answer, confidence: 7 } });
    expect(await classifyWithAi(provider, settings, user, [], thread)).toMatchObject({ ok: false, reason: "invalid_output" });
  });
});

describe("the static prompt", () => {
  it("holds nothing that varies per call, so it can be cached", () => {
    expect(CLASSIFY_PROMPT).not.toMatch(/\{\{|\d{4}-\d{2}-\d{2}/);
    expect(CLASSIFY_PROMPT_WITH_EXAMPLES.startsWith(CLASSIFY_PROMPT)).toBe(true);
  });
});
