import { LlmError, REWRITE_MAX_CHARS, SEARCH_MAX_CHARS, type LlmProvider } from "@clearbox/ai";
import {
  AssistError,
  briefingForUser,
  followUpNudge,
  parseSearchForUser,
  rewriteForUser,
  threadDraftReply,
  threadSmartReplies,
  threadSummary,
  type AssistDeps,
} from "@clearbox/mail";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { MailProviders } from "../mail/providers";
import { HttpError } from "../plugins/errors";
import { requireSession } from "../plugins/session";

const IdParams = z.object({ id: z.uuid() });
const Tone = z.enum(["concise", "friendly", "formal"]);
const RepliesBody = z.object({ tone: Tone.default("concise") }).strict();
const DraftBody = z.object({ threadId: z.uuid(), tone: Tone }).strict();
const RewriteBody = z
  .object({
    text: z.string().trim().min(1).max(REWRITE_MAX_CHARS),
    mode: z.enum(["rewrite", "shorten", "formal", "friendly", "grammar"]),
  })
  .strict();
const SearchBody = z
  .object({
    text: z.string().trim().min(1).max(SEARCH_MAX_CHARS),
    // Custom labels live in the browser for now, so it names them.
    labels: z
      .array(z.object({ id: z.string().min(1).max(64), name: z.string().trim().min(1).max(80) }).strict())
      .max(50)
      .default([]),
  })
  .strict();

/**
 * The on-demand AI features (design §3 and §5). Each call checks the user's daily token
 * limit and is recorded in ai_usage. Without OPENAI_API_KEY they answer 503 and the web
 * app hides them.
 */
export async function assistRoutes(app: FastifyInstance, opts: { providers: MailProviders; llm: LlmProvider | null }) {
  const { config, db, redis } = app.deps;
  // Each call costs money, so these are limited more tightly than the rest of the API.
  const limits = { rateLimit: { max: 30, timeWindow: "1 minute" } };

  function deps(): AssistDeps {
    if (!opts.llm) throw new HttpError(503, "ai_off", "AI features are off on this server.");
    return {
      db,
      redis,
      providers: opts.providers,
      tokenKeys: config.tokenKeys,
      contentKeys: config.contentKeys,
      llm: opts.llm,
      ai: config.ai,
      bodyTtlSeconds: config.bodyCacheTtlSeconds,
    };
  }

  /** Errors the user can act on get a clear message; none carries email content. */
  async function answer<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AssistError) {
        const status = error.code === "limit" ? 429 : error.code === "not_found" ? 404 : 502;
        const code = error.code === "limit" ? "ai_limit" : error.code === "not_found" ? "not_found" : "ai_no_answer";
        throw new HttpError(status, code, error.message);
      }
      if (error instanceof LlmError) {
        if (error.code === "rate_limited" || error.code === "unavailable") {
          if (error.retryAfterMs) reply.header("retry-after", String(Math.ceil(error.retryAfterMs / 1000)));
          throw new HttpError(503, "ai_busy", "The AI service is busy. Try again in a moment.");
        }
        // A bad key or a refused request: an operator problem, logged by code only.
        app.log.error({ code: error.code, status: error.status }, "openai call failed");
        throw new HttpError(502, "ai_unavailable", "AI features aren't working right now.");
      }
      throw error;
    }
  }

  app.post("/threads/:id/summary", { preHandler: requireSession, config: limits }, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const d = deps();
    return { summary: await answer(reply, () => threadSummary(d, request.session!.userId, id)) };
  });

  app.post("/threads/:id/smart-replies", { preHandler: requireSession, config: limits }, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const { tone } = RepliesBody.parse(request.body ?? {});
    const d = deps();
    return { replies: await answer(reply, () => threadSmartReplies(d, request.session!.userId, id, tone)) };
  });

  app.post("/ai/draft-reply", { preHandler: requireSession, config: limits }, async (request, reply) => {
    const { threadId, tone } = DraftBody.parse(request.body);
    const d = deps();
    return { text: await answer(reply, () => threadDraftReply(d, request.session!.userId, threadId, tone)) };
  });

  /** A drafted follow-up for someone who hasn't replied. The user reviews it before sending. */
  app.post("/follow-ups/:id/nudge", { preHandler: requireSession, config: limits }, async (request, reply) => {
    const { id } = IdParams.parse(request.params);
    const { tone } = RepliesBody.parse(request.body ?? {});
    const d = deps();
    return { text: await answer(reply, () => followUpNudge(d, request.session!.userId, id, tone)) };
  });

  app.post("/ai/rewrite", { preHandler: requireSession, config: limits }, async (request, reply) => {
    const { text, mode } = RewriteBody.parse(request.body);
    const d = deps();
    return { text: await answer(reply, () => rewriteForUser(d, request.session!.userId, text, mode)) };
  });

  app.post("/search/parse", { preHandler: requireSession, config: limits }, async (request, reply) => {
    const { text, labels } = SearchBody.parse(request.body);
    const d = deps();
    return answer(reply, () => parseSearchForUser(d, request.session!.userId, text, labels));
  });

  /** Today's briefing, written on the first request of the user's day and then kept. */
  app.get("/briefing", { preHandler: requireSession, config: limits }, async (request, reply) => {
    const d = deps();
    return answer(reply, () => briefingForUser(d, request.session!.userId));
  });
}
