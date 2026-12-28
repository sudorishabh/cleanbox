import type { Counts, Thread, ThreadFilter } from "@/lib/types";
import { ServiceError } from "../mock/simulate";
import type { EmailService, ThreadPage } from "../types";
import { apiFetch } from "./client";

const PAGE_SIZE = 50;

/** The filter as GET /threads query parameters. */
export function threadQuery(filter: ThreadFilter, cursor?: string): URLSearchParams {
  const q = new URLSearchParams();
  const list = (key: string, values?: string[]) => values?.length && q.set(key, values.join(","));
  list("account", filter.accountIds);
  list("status", filter.statuses);
  list("type", filter.types);
  list("priority", filter.priorities);
  list("label", filter.labelIds);
  if (filter.vipOnly) q.set("vip", "true");
  if (filter.unreadOnly) q.set("unread", "true");
  if (filter.hasAttachment) q.set("attachment", "true");
  if (filter.dateRange?.from) q.set("after", filter.dateRange.from);
  if (filter.dateRange?.to) q.set("before", filter.dateRange.to);
  if (filter.from) q.set("from", filter.from);
  if (filter.query) q.set("q", filter.query);
  if (cursor) q.set("cursor", cursor);
  q.set("limit", String(PAGE_SIZE));
  return q;
}

const later = (what: string) => () => Promise.reject(new ServiceError(`${what} arrives in a later update.`));

export const apiEmailService: EmailService = {
  getThreads(filter, options) {
    return apiFetch<ThreadPage>(`/threads?${threadQuery(filter, options?.cursor)}`);
  },

  async getThread(id) {
    try {
      return await apiFetch<Thread>(`/threads/${id}`);
    } catch (error) {
      if (error instanceof ServiceError && error.status === 404) return null;
      throw error;
    }
  },

  getCounts(filter) {
    const q = new URLSearchParams();
    if (filter?.accountIds?.length) q.set("account", filter.accountIds.join(","));
    return apiFetch<Counts>(`/threads/counts${q.size ? `?${q}` : ""}`);
  },

  updateThreads(ids, patch) {
    return apiFetch<Thread[]>("/threads", { method: "PATCH", body: JSON.stringify({ ids, patch }) });
  },

  async restoreThreads(snapshots) {
    if (snapshots.length === 0) return;
    await apiFetch("/threads/restore", { method: "POST", body: JSON.stringify({ ids: snapshots.map((t) => t.id) }) });
  },

  // Until AI feedback is stored (Milestone 4), a correction is an edit like any other.
  async correctCategory(id, correction) {
    const patch = correction.to.kind === "status" ? { status: correction.to.value } : { type: correction.to.value };
    const [thread] = await apiEmailService.updateThreads([id], patch);
    if (!thread) throw new ServiceError("That conversation isn't here any more.");
    return thread;
  },

  // Plain-language search parsing is AI (Milestone 5); for now the text goes to Gmail's search.
  async parseSearch(text) {
    return { query: text.trim() };
  },

  async send(email) {
    const res = await apiFetch<{ threadId?: string | null; id?: string; scheduledFor?: string }>("/messages", {
      method: "POST",
      body: JSON.stringify({ ...email, cc: email.cc ?? [] }),
    });
    return { threadId: res.threadId ?? undefined, scheduledFor: res.scheduledFor, scheduledId: res.id };
  },

  setActionItem: later("Action items"),
  unsubscribe: later("Unsubscribing from Clearbox"),
};
