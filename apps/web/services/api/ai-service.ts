import type { AiService } from "../types";
import { apiFetch } from "./client";

/**
 * The on-demand AI features (Milestone 5). Each call is billed and counted against the
 * daily limit; errors carry the API's message ("Daily AI limit reached…").
 */
export const apiAiService: AiService = {
  getBriefing() {
    return apiFetch("/briefing");
  },
  async getSummary(threadId) {
    const { summary } = await apiFetch<{ summary: string | null }>(`/threads/${threadId}/summary`, { method: "POST" });
    return summary;
  },
  async getSmartReplies(threadId, tone) {
    const { replies } = await apiFetch<{ replies: [string, string, string] }>(`/threads/${threadId}/smart-replies`, {
      method: "POST",
      body: JSON.stringify({ tone }),
    });
    return replies;
  },
  async draftReply(threadId, tone) {
    const { text } = await apiFetch<{ text: string }>("/ai/draft-reply", { method: "POST", body: JSON.stringify({ threadId, tone }) });
    return text;
  },
  async rewrite(text, mode) {
    const { text: result } = await apiFetch<{ text: string }>("/ai/rewrite", { method: "POST", body: JSON.stringify({ text, mode }) });
    return result;
  },
  async draftNudge(followUpId, tone) {
    const { text } = await apiFetch<{ text: string }>(`/follow-ups/${followUpId}/nudge`, { method: "POST", body: JSON.stringify({ tone }) });
    return text;
  },
};
