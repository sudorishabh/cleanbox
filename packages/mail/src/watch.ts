import { schema, type Database } from "@clearbox/db";
import { ProviderError } from "@clearbox/providers";
import { and, eq, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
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

/** Gmail watches last 7 days; renewing daily any that end within 2 keeps one missed run harmless. */
const RENEW_WITHIN_MS = 2 * 86_400_000;

/**
 * Starts or renews Gmail push for one mailbox. Push only says "something changed": the
 * history cursor stays the one sync keeps, so nothing between the two is skipped.
 */
export async function startWatch(deps: SyncDeps, mailboxId: string, topicName: string): Promise<boolean> {
  const loaded = await loadMailbox(deps, mailboxId);
  if (loaded.stopped || loaded.mailbox.provider !== "gmail") return false;
  try {
    const watch = await loaded.provider.watch(loaded.ctx, { kind: "pubsub", topicName });
    await deps.db.update(schema.mailboxes).set({ watchExpiresAt: watch.expiresAt }).where(eq(schema.mailboxes.id, mailboxId));
    return true;
  } catch (error) {
    if (error instanceof ProviderError && error.code === "auth-revoked") {
      await markDisconnected(deps.db, mailboxId);
      return false;
    }
    throw error;
  }
}

/** The daily renewal: every connected Gmail mailbox whose watch is missing or ends soon. */
export async function renewWatches(deps: SyncDeps, topicName: string): Promise<{ renewed: number; failed: number }> {
  const now = deps.now?.() ?? new Date();
  const due = await deps.db
    .select({ id: schema.mailboxes.id })
    .from(schema.mailboxes)
    .where(
      and(
        eq(schema.mailboxes.provider, "gmail"),
        ne(schema.mailboxes.syncState, "disconnected"),
        or(isNull(schema.mailboxes.watchExpiresAt), lt(schema.mailboxes.watchExpiresAt, new Date(now.getTime() + RENEW_WITHIN_MS))),
      ),
    );
  let renewed = 0;
  let failed = 0;
  for (const { id } of due) {
    try {
      if (await startWatch(deps, id, topicName)) renewed++;
    } catch {
      // Tomorrow's run tries again, and the poll covers the gap meanwhile.
      failed++;
    }
  }
  return { renewed, failed };
}
