/**
 * The only module that talks to OpenAI (design §5). Every client is built with
 * `responsesOnlyFetch`, and every request is self-contained with `store: false`.
 */
export { costOf, loadAiConfig, type AiConfig, type ModelPrice } from "./config";
export {
  createOpenAiProvider,
  LlmError,
  type AiFeature,
  type LlmErrorCode,
  type LlmProvider,
  type LlmUsage,
  type OpenAiOptions,
  type StructuredRequest,
  type StructuredResult,
} from "./provider";
export { ForbiddenOpenAiRequest, responsesOnlyFetch } from "./responses-only-fetch";
