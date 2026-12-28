import { describe, expect, it, vi } from "vitest";
import { ForbiddenOpenAiRequest, responsesOnlyFetch } from "./responses-only-fetch";

const API = "https://api.openai.com/v1";

function setup() {
  const base = vi.fn(async () => new Response("{}", { status: 200 }));
  const guarded = responsesOnlyFetch(base as unknown as typeof fetch, API);
  const post = (path: string, body: unknown, method = "POST") =>
    guarded(`${API}${path}`, { method, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { base, guarded, post };
}

const ok = { model: "gpt-6-luna", store: false, input: [{ role: "user", content: "Classify this thread." }] };

describe("responsesOnlyFetch", () => {
  it("sends a self-contained Responses API call with store: false", async () => {
    const { base, post } = setup();
    await post("/responses", ok);
    expect(base).toHaveBeenCalledOnce();
  });

  it.each([
    ["Files", "/files"],
    ["Batch", "/batches"],
    ["vector stores", "/vector_stores"],
    ["Conversations", "/conversations"],
    ["Assistants", "/assistants"],
    ["Chat Completions", "/chat/completions"],
    ["a stored response", "/responses/resp_123"],
  ])("blocks %s before anything is sent", async (_label, path) => {
    const { base, post } = setup();
    await expect(post(path, ok)).rejects.toBeInstanceOf(ForbiddenOpenAiRequest);
    expect(base).not.toHaveBeenCalled();
  });

  it.each([
    ["store left out", { ...ok, store: undefined }],
    ["store: true", { ...ok, store: true }],
    ["a previous response", { ...ok, previous_response_id: "resp_1" }],
    ["a conversation", { ...ok, conversation: "conv_1" }],
    ["background mode", { ...ok, background: true }],
    ["file search", { ...ok, tools: [{ type: "file_search", vector_store_ids: ["vs_1"] }] }],
    ["an uploaded file", { ...ok, input: [{ role: "user", content: [{ type: "input_file", file_id: "file_1" }] }] }],
  ])("blocks a request with %s", async (_label, body) => {
    const { base, post } = setup();
    await expect(post("/responses", body)).rejects.toBeInstanceOf(ForbiddenOpenAiRequest);
    expect(base).not.toHaveBeenCalled();
  });

  it("blocks other methods and bodies it can't read", async () => {
    const { post } = setup();
    await expect(post("/responses", ok, "GET")).rejects.toThrow(/only POST/);
    await expect(post("/responses", "not json")).rejects.toThrow(/valid JSON/);
    await expect(post("/responses", [ok])).rejects.toThrow(/JSON object/);
  });

  it("blocks another host and query parameters", async () => {
    const { guarded } = setup();
    const body = JSON.stringify(ok);
    await expect(guarded("https://evil.example/v1/responses", { method: "POST", body })).rejects.toThrow(/only/);
    await expect(guarded(`${API}/responses?stream=true`, { method: "POST", body })).rejects.toThrow(/query/);
  });

  it("never repeats request content in the error", async () => {
    const { post } = setup();
    const secret = "Quarterly figures for Acme";
    const error = await post("/files", { ...ok, input: secret }).catch((e: Error) => e);
    expect(String(error)).not.toContain(secret);
  });
});
