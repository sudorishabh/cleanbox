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
export {
  classifyWithAi,
  CLASSIFY_MAX_OUTPUT_TOKENS,
  type AiClassification,
  type CallInfo,
  type ClassifySettings,
} from "./classify/classify";
export {
  buildEmailBlock,
  buildUserContext,
  domainOf,
  ownText,
  type ClassifyMessage,
  type ClassifyThreadInput,
  type CorrectionExample,
  type UserContext,
} from "./classify/input";
export { CLASSIFY_PROMPT, CLASSIFY_PROMPT_WITH_EXAMPLES, type PromptVariant } from "./classify/prompt";
export {
  BRIEFING_MAX_ITEMS,
  buildBriefingFacts,
  buildThreadBlock,
  draftNudge,
  draftReply,
  greetingFor,
  localDateTime,
  parseSearch,
  REWRITE_MAX_CHARS,
  rewriteText,
  SEARCH_MAX_CHARS,
  suggestReplies,
  summarizeThread,
  worthSummarizing,
  writeBriefing,
  type BriefingFacts,
  type FeatureResult,
  type FeatureSettings,
  type FeatureUser,
  type RewriteMode,
  type SearchContext,
} from "./features/features";
export { NUDGE_PROMPT, SUMMARY_PROMPT } from "./features/prompts";
