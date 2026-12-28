import { ProviderError, type MailProvider, type MessageBody, type ProviderMessageMeta } from "@clearbox/providers";

/** An in-memory MailProvider: threads by id, listed in pages, with call counters. */
export function fakeProvider(threads: Record<string, ProviderMessageMeta[]>, bodies: Record<string, string> = {}) {
  const calls = { list: 0, getThread: 0, getBodies: [] as string[][], refresh: 0 };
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
    search: async () => ({ items: [] }),
  };
  return { provider, calls };
}
