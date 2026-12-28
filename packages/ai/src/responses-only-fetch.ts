/**
 * Runtime guard for every request to OpenAI, on top of the lint rule.
 *
 * Only `POST /v1/responses` with `store: false` may leave the process. Everything the
 * design forbids (Files, Batch, vector stores, Conversations, Assistants, stored
 * responses) lives on other paths or needs one of the fields refused below, so a call
 * that slips past the lint rule still fails here, before any data is sent.
 */

/** Keys that point at data stored on OpenAI's side, refused at any depth. */
const STORED_STATE_KEYS = new Set(["previous_response_id", "conversation", "file_id", "vector_store_ids"]);

export class ForbiddenOpenAiRequest extends Error {
  constructor(reason: string) {
    // Reasons name paths and fields only, never request content.
    super(`Blocked OpenAI request: ${reason}`);
    this.name = "ForbiddenOpenAiRequest";
  }
}

function findStoredStateKey(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findStoredStateKey(item);
      if (found) return found;
    }
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (STORED_STATE_KEYS.has(key)) return key;
      const found = findStoredStateKey(child);
      if (found) return found;
    }
  }
  return null;
}

/** Throws unless the request is a self-contained, unstored Responses API call. */
export function assertAllowedOpenAiRequest(url: URL, method: string, body: unknown, baseUrl: URL): void {
  const allowed = new URL(`${baseUrl.pathname.replace(/\/$/, "")}/responses`, baseUrl);
  if (url.origin !== allowed.origin || url.pathname !== allowed.pathname) {
    throw new ForbiddenOpenAiRequest(`only ${allowed.pathname} is allowed, not ${url.pathname}`);
  }
  if (method !== "POST") throw new ForbiddenOpenAiRequest(`only POST is allowed, not ${method}`);
  if (url.search) throw new ForbiddenOpenAiRequest("query parameters are not allowed");
  if (typeof body !== "string") throw new ForbiddenOpenAiRequest("the body must be JSON text");

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new ForbiddenOpenAiRequest("the body is not valid JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ForbiddenOpenAiRequest("the body must be a JSON object");
  }
  const request = payload as Record<string, unknown>;
  if (request.store !== false) throw new ForbiddenOpenAiRequest("store must be false");
  if (request.background) throw new ForbiddenOpenAiRequest("background mode stores the response");
  const tools = Array.isArray(request.tools) ? request.tools : [];
  if (tools.some((t) => (t as { type?: unknown })?.type === "file_search")) {
    throw new ForbiddenOpenAiRequest("file_search uses vector stores");
  }
  const stored = findStoredStateKey(request);
  if (stored) throw new ForbiddenOpenAiRequest(`${stored} refers to data stored at OpenAI`);
}

/**
 * Wraps fetch for the OpenAI client (`new OpenAI({ fetch: responsesOnlyFetch() })`).
 * A blocked call throws before anything is sent. The client treats a thrown fetch as a
 * connection error, so the adapter sets `maxRetries` low and reports the `cause`.
 */
export function responsesOnlyFetch(
  base: typeof fetch = fetch,
  baseUrl: string = "https://api.openai.com/v1",
): typeof fetch {
  const root = new URL(baseUrl);
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    assertAllowedOpenAiRequest(url, method, init?.body, root);
    return base(input, init);
  };
}
