import {
  ProviderError,
  type ChangeSet,
  type MailAction,
  type MailProvider,
  type MessageBody,
  type OutgoingMime,
  type ProviderMessageMeta,
} from "@clearbox/providers";

/** An in-memory MailProvider: threads by id, listed in pages, with call counters. */
export function fakeProvider(threads: Record<string, ProviderMessageMeta[]>, bodies: Record<string, string> = {}) {
  const calls = {
    list: 0,
    getThread: 0,
    getBodies: [] as string[][],
    refresh: 0,
    actions: [] as { threadId: string; actions: MailAction[] }[],
    sent: [] as OutgoingMime[],
    drafts: [] as OutgoingMime[],
    sentDrafts: [] as string[],
  };
  /** What getChanges returns next; tests set it. */
  const state = { changes: { kind: "changes", providerThreadIds: [], nextCursor: "history-1" } as ChangeSet, missingDrafts: new Set<string>() };
  const provider: MailProvider = {
    provider: "gmail",
    scopes: [],
    requiredScopes: [],
    authorizeUrl: () => "https://accounts.example/authorize",
    exchangeCode: () => Promise.reject(new Error("not used")),
    refresh: async () => {
      calls.refresh++;
      return { accessToken: "fresh", refreshToken: "refresh", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] };
    },
    revoke: async () => {},
    async listThreadIds(_ctx, { pageToken, pageSize }) {
      calls.list++;
      const ids = Object.keys(threads);
      const start = pageToken ? Number(pageToken) : 0;
      const end = start + pageSize;
      return {
        items: ids.slice(start, end),
        nextPageToken: end < ids.length ? String(end) : undefined,
        estimatedTotal: ids.length,
      };
    },
    async getThread(_ctx, id) {
      calls.getThread++;
      const t = threads[id];
      if (!t) throw new ProviderError("not-found", "threads.get returned 404");
      return t;
    },
    async getBodies(_ctx, ids): Promise<MessageBody[]> {
      calls.getBodies.push(ids);
      return ids.map((providerMessageId) => ({ providerMessageId, text: bodies[providerMessageId] ?? "" }));
    },
    currentCursor: async () => "history-1",
    search: async () => [],
    getChanges: async () => state.changes,
    watch: async () => ({ cursor: "history-1", expiresAt: new Date(Date.now() + 7 * 86_400_000) }),
    stopWatch: async () => {},
    async applyActions(_ctx, threadId, actions) {
      calls.actions.push({ threadId, actions });
    },
    async send(_ctx, mail) {
      calls.sent.push(mail);
      return { providerMessageId: `sent-${calls.sent.length}`, providerThreadId: mail.reply?.providerThreadId ?? `new-${calls.sent.length}` };
    },
    async createDraft(_ctx, mail) {
      calls.drafts.push(mail);
      return { providerDraftId: `draft-${calls.drafts.length}` };
    },
    async sendDraft(_ctx, draftId) {
      if (state.missingDrafts.has(draftId)) throw new ProviderError("not-found", "drafts.send returned 404");
      calls.sentDrafts.push(draftId);
      return { providerMessageId: `sent-${draftId}`, providerThreadId: `thread-${draftId}` };
    },
  };
  return { provider, calls, state };
}
