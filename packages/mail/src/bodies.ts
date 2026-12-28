import type { MailProvider, ProviderContext } from "@clearbox/providers";
import { decryptField, encryptField, fieldAad, type KeyRing } from "@clearbox/shared/crypto";
import type { Redis } from "ioredis";

export interface BodyDeps {
  redis: Redis;
  contentKeys: KeyRing;
  provider: MailProvider;
  ttlSeconds: number;
}

const key = (messageId: string) => `cb:body:${messageId}`;
const aad = (messageId: string) => fieldAad("bodies", messageId, "text");

/**
 * Message bodies, fetched from the provider when a thread is opened and cached in Redis
 * encrypted with the content key for a short time (design §2). Never written to Postgres.
 * Returns plain text by message row id.
 */
export async function getBodies(
  deps: BodyDeps,
  ctx: ProviderContext,
  messages: { id: string; providerMessageId: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (messages.length === 0) return out;

  const cached = await deps.redis.mget(...messages.map((m) => key(m.id)));
  const missing: typeof messages = [];
  messages.forEach((m, i) => {
    const hit = cached[i];
    const sep = hit?.indexOf(":") ?? -1;
    if (hit && sep > 0) {
      try {
        const field = { keyVersion: Number(hit.slice(0, sep)), value: Buffer.from(hit.slice(sep + 1), "base64") };
        out.set(m.id, decryptField(deps.contentKeys, field, aad(m.id)));
        return;
      } catch {
        // A retired key or a damaged entry: fetch again.
      }
    }
    missing.push(m);
  });
  if (missing.length === 0) return out;

  const bodies = await deps.provider.getBodies(ctx, missing.map((m) => m.providerMessageId));
  const byProviderId = new Map(bodies.map((b) => [b.providerMessageId, b.text]));
  const pipeline = deps.redis.pipeline();
  for (const m of missing) {
    const text = byProviderId.get(m.providerMessageId) ?? "";
    out.set(m.id, text);
    const sealed = encryptField(deps.contentKeys, text, aad(m.id));
    pipeline.set(key(m.id), `${sealed.keyVersion}:${sealed.value.toString("base64")}`, "EX", deps.ttlSeconds);
  }
  await pipeline.exec();
  return out;
}

/** Drops cached bodies, e.g. when a mailbox is disconnected. */
export async function forgetBodies(redis: Redis, messageIds: string[]) {
  for (let i = 0; i < messageIds.length; i += 500) {
    const chunk = messageIds.slice(i, i + 500).map(key);
    if (chunk.length) await redis.del(...chunk);
  }
}
