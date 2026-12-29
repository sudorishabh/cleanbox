import type { FollowUpService } from "../types";
import { apiFetch } from "./client";

/** "Remind me if no reply" (Milestone 7): timers kept by the server, which notifies when one falls due. */
export const apiFollowUpService: FollowUpService = {
  list() {
    return apiFetch("/follow-ups");
  },
  create(threadId, days) {
    return apiFetch("/follow-ups", { method: "POST", body: JSON.stringify({ threadId, days }) });
  },
};
