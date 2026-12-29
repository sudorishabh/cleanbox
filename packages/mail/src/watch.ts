import { schema, type Database } from "@clearbox/db";
import { ProviderError, type WatchTarget } from "@clearbox/providers";
import type { Provider } from "@clearbox/shared";
import { randomToken, safeEqual, sha256 } from "@clearbox/shared/crypto";
import { and, eq, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { loadMailbox, type SyncDeps } from "./sync";
import { markDisconnected } from "./tokens";

/**
 * Mailboxes the one-minute poll reads changes for: any with a cursor, unless waiting on a
 * reconnect. One still in its first sync is polled too: the sync lock drops the poll while
 * the first sync runs, and a mailbox left showing "Syncing" recovers on the next poll.
 */
export async function mailboxesToPoll(db: Database): Promise<string[]> {
  const rows = await db
    .select({ id: schema.mailboxes.id })
    .from(schema.mailboxes)
    .where(and(isNotNull(schema.mailboxes.historyCursor), ne(schema.mailboxes.syncState, "disconnected")));
  return rows.map((r) => r.id);
}

/** What push is set up for. Without an entry, that provider's mailboxes are only polled. */
export interface PushSettings {
  /** Gmail: the Pub/Sub topic Gmail publishes to. */
  gmailTopic?: string;
  /** Outlook: the API's public origin, which Graph posts to (PUBLIC_WEBHOOK_BASE_URL). */
  webhookBaseUrl?: string;
}

export const GRAPH_WEBHOOK_PATH = "/v1/webhooks/graph";
export const GRAPH_LIFECYCLE_PATH = "/v1/webhooks/graph/lifecycle";

/** The providers push is on for. */
export function pushProviders(push: PushSettings): Provider[] {
  return [...(push.gmailTopic ? (["gmail"] as const) : []), ...(push.webhookBaseUrl ? (["outlook"] as const) : [])];
}

/** Gmail watches and Graph subscriptions last about 7 days; renewing daily any that end within 2 keeps one missed run harmless. */
const RENEW_WITHIN_MS = 2 * 86_400_000;

/**
 * Starts or renews push for one mailbox. Push only says "something changed": the history
 * cursor stays the one sync keeps, so nothing between the two is skipped.
 *
 * A Graph subscription carries a clientState that every notification echoes. A new one is
 * random; only its hash is stored. A renewal keeps the subscription's original clientState.
 */
export async function startWatch(deps: SyncDeps, mailboxId: string, push: PushSettings): Promise<boolean> {
  const loaded = await loadMailbox(deps, mailboxId);
  if (loaded.stopped) return false;
  const { mailbox, provider, ctx } = loaded;
  let target: WatchTarget;
  let clientState: string | undefined;
  if (mailbox.provider === "gmail" && push.gmailTopic) {
    target = { kind: "pubsub", topicName: push.gmailTopic };
  } else if (mailbox.provider === "outlook" && push.webhookBaseUrl) {
    clientState = randomToken(32);
    const base = push.webhookBaseUrl.replace(/\/+$/, "");
    target = { kind: "webhook", notificationUrl: `${base}${GRAPH_WEBHOOK_PATH}`, lifecycleUrl: `${base}${GRAPH_LIFECYCLE_PATH}`, clientState };
  } else {
    return false;
  }
  try {
    const watch = await provider.watch(ctx, target, { watchId: mailbox.watchId ?? undefined });
    await deps.db
      .update(schema.mailboxes)
      .set({
        watchExpiresAt: watch.expiresAt,
        ...(watch.watchId ? { watchId: watch.watchId } : {}),
        ...(clientState && !watch.renewed ? { watchSecretHash: sha256(clientState) } : {}),
      })
      .where(eq(schema.mailboxes.id, mailboxId));
    return true;
  } catch (error) {
    if (error instanceof ProviderError && error.code === "auth-revoked") {
      await markDisconnected(deps.db, mailboxId);
      return false;
    }
    throw error;
  }
}

/** The daily renewal: every connected mailbox with push on whose watch is missing or ends soon. */
export async function renewWatches(deps: SyncDeps, push: PushSettings): Promise<{ renewed: number; failed: number }> {
  const providers = pushProviders(push);
  if (providers.length === 0) return { renewed: 0, failed: 0 };
  const now = deps.now?.() ?? new Date();
  const due = await deps.db
    .select({ id: schema.mailboxes.id })
    .from(schema.mailboxes)
    .where(
      and(
        inArray(schema.mailboxes.provider, providers),
        ne(schema.mailboxes.syncState, "disconnected"),
        or(isNull(schema.mailboxes.watchExpiresAt), lt(schema.mailboxes.watchExpiresAt, new Date(now.getTime() + RENEW_WITHIN_MS))),
      ),
    );
  let renewed = 0;
  let failed = 0;
  for (const { id } of due) {
    try {
      if (await startWatch(deps, id, push)) renewed++;
    } catch {
      // Tomorrow's run tries again, and the poll covers the gap meanwhile.
      failed++;
    }
  }
  return { renewed, failed };
}

/**
 * The mailbox a Graph notification is for, if its subscription is one Clearbox holds and
 * its clientState matches. Anything else is ignored by the webhook.
 */
export async function graphNotificationMailbox(db: Database, subscriptionId: string, clientState: string | undefined) {
  if (!clientState) return undefined;
  const [row] = await db
    .select({ id: schema.mailboxes.id, hash: schema.mailboxes.watchSecretHash, syncState: schema.mailboxes.syncState })
    .from(schema.mailboxes)
    .where(and(eq(schema.mailboxes.provider, "outlook"), eq(schema.mailboxes.watchId, subscriptionId)));
  if (!row?.hash || row.syncState === "disconnected" || !safeEqual(sha256(clientState), row.hash)) return undefined;
  return row.id;
}

/**
 * Graph lifecycle events (design §4): reauthorizationRequired renews the subscription,
 * subscriptionRemoved makes a new one, and missed asks for a changes sync, which the
 * caller queues since delta catches up on whatever the missed notifications were about.
 */
export async function onGraphLifecycle(
  deps: SyncDeps,
  mailboxId: string,
  event: string,
  push: PushSettings,
): Promise<"renewed" | "resubscribed" | "sync" | "ignored"> {
  if (event === "missed") return "sync";
  if (event === "subscriptionRemoved") {
    await deps.db.update(schema.mailboxes).set({ watchId: null, watchSecretHash: null, watchExpiresAt: null }).where(eq(schema.mailboxes.id, mailboxId));
    return (await startWatch(deps, mailboxId, push)) ? "resubscribed" : "ignored";
  }
  if (event === "reauthorizationRequired") return (await startWatch(deps, mailboxId, push)) ? "renewed" : "ignored";
  return "ignored";
}
