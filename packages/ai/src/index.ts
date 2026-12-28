/**
 * The only module that talks to OpenAI (design §5). Milestone 4 adds the LlmProvider
 * adapter here; it must build its client with `responsesOnlyFetch`.
 */
export { ForbiddenOpenAiRequest, responsesOnlyFetch } from "./responses-only-fetch";
