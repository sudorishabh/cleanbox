import { schema } from "@clearbox/db";
import { getBodies, mailboxContext, markDisconnected, recheckThreads, type ActionQueue, type MailboxRow } from "@clearbox/mail";
import { sealReason } from "@clearbox/db/sealed";
import { ProviderError } from "@clearbox/providers";
import { ACTION_STATUSES, EMAIL_TYPES, PRIORITY_LEVELS } from "@clearbox/shared";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { CorrectionSchema, recordCorrection } from "../mail/corrections";
import type { MailProviders } from "../mail/providers";
import { applyThreadPatch, restoreThreads, sendToProvider, ThreadPatchSchema } from "../mail/thread-edits";
import { decodeCursor, ThreadReader, type ThreadQuery } from "../mail/threads";
import { HttpError } from "../plugins/errors";
import { requireSession } from "../plugins/session";

/** Threads per provider search; matches outside the synced window aren't shown. */
const SEARCH_LIMIT = 100;

/** "a,b,c" in a query string, each checked against `item`. */
const csv = <T extends z.ZodType<string, string>>(item: T) =>
  z
    .string()
    .max(4000)
    .optional()
    .transform((v) => (v ? v.split(",").filter(Boolean) : undefined))
    .pipe(z.array(item).max(50).optional());
const flag = z
  .enum(["true", "false"])
  .optional()
  .transform((v) => v === "true");

const ListQuery = z.object({
  account: csv(z.uuid()),
  status: csv(z.enum(ACTION_STATUSES)),
  type: csv(z.enum(EMAIL_TYPES)),
  priority: csv(z.enum(PRIORITY_LEVELS)),
  label: csv(z.string().max(64)),
  vip: flag,
  unread: flag,
  attachment: flag,
  after: z.iso.datetime({ offset: true }).optional(),
  before: z.iso.datetime({ offset: true }).optional(),
  from: z.string().trim().max(200).optional(),
  q: z.string().trim().max(500).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const CountsQuery = z.object({ account: csv(z.uuid()) });
const IdParams = z.object({ id: z.uuid() });
const Ids = z.array(z.uuid()).min(1).max(200);
const PatchBody = z.object({ ids: Ids, patch: ThreadPatchSchema });
const RestoreBody = z.object({ ids: Ids });
const ActionItemParams = z.object({ id: z.uuid(), itemId: z.uuid() });
const ActionItemBody = z.object({ done: z.boolean() }).strict();

export async function threadRoutes(app: FastifyInstance, opts: { providers: MailProviders; actionQueue: ActionQueue }) {
  const { config, db, redis } = app.deps;
  const reader = new ThreadReader(db, config.contentKeys);
  const tokenKeys = config.tokenKeys;

  /** Gmail's own search, run in each mailbox; the list then shows the synced threads it found. */
  async function providerSearch(request: FastifyRequest, text: string, accountIds?: string[]) {
    const mailboxes = await db
      .select()
      .from(schema.mailboxes)
      .where(
        and(
          eq(schema.mailboxes.userId, request.session!.userId),
          ne(schema.mailboxes.syncState, "disconnected"),
          accountIds?.length ? inArray(schema.mailboxes.id, accountIds) : undefined,
        ),
      );
    return Promise.all(
      mailboxes.map(async (mailbox: MailboxRow) => {
        const provider = opts.providers[mailbox.provider];
        if (!provider) return { mailboxId: mailbox.id, providerThreadIds: [] };
        try {
          const ctx = mailboxContext({ db, tokenKeys, provider }, mailbox);
          return { mailboxId: mailbox.id, providerThreadIds: await provider.search(ctx, text, SEARCH_LIMIT) };
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          if (error.code === "auth-revoked") await markDisconnected(db, mailbox.id);
          request.log.warn({ code: error.code, mailboxId: mailbox.id }, "provider search failed");
          return { mailboxId: mailbox.id, providerThreadIds: [] };
        }
      }),
    );
  }

  app.get("/threads", { preHandler: requireSession }, async (request) => {
    const p = ListQuery.parse(request.query);
    const cursor = p.cursor ? decodeCursor(p.cursor) : undefined;
    if (cursor === null) throw new HttpError(400, "invalid_cursor", "That page link is out of date. Reload the list.");
    const query: ThreadQuery = {
      accountIds: p.account,
      statuses: p.status,
      types: p.type,
      priorities: p.priority,
      labelIds: p.label,
      vipOnly: p.vip,
      unreadOnly: p.unread,
      hasAttachment: p.attachment,
      after: p.after ? new Date(p.after) : undefined,
      before: p.before ? new Date(p.before) : undefined,
      from: p.from || undefined,
      searching: Boolean(p.q || p.from),
      providerMatches: p.q ? await providerSearch(request, p.q, p.account) : undefined,
      cursor,
      limit: p.limit,
    };
    return reader.list(request.session!.userId, query);
  });

  app.get("/threads/counts", { preHandler: requireSession }, async (request) => {
    const { account } = CountsQuery.parse(request.query);
    return reader.counts(request.session!.userId, account);
  });

  /** The reading pane: bodies come from the provider, cached encrypted in Redis for a short time. */
  app.get("/threads/:id", { preHandler: requireSession }, async (request) => {
    const { id } = IdParams.parse(request.params);
    const found = await reader.one(request.session!.userId, id);
    if (!found) throw new HttpError(404, "not_found", "That conversation isn't here any more.");
    const { row, messages } = found;

    const [mailbox] = await db.select().from(schema.mailboxes).where(eq(schema.mailboxes.id, row.t.mailboxId));
    const provider = mailbox && opts.providers[mailbox.provider];
    let bodies: Map<string, string> | undefined;
    if (mailbox && provider && mailbox.syncState !== "disconnected") {
      try {
        const ctx = mailboxContext({ db, tokenKeys, provider }, mailbox);
        bodies = await getBodies({ redis, contentKeys: config.contentKeys, provider, ttlSeconds: config.bodyCacheTtlSeconds }, ctx, messages);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        if (error.code === "auth-revoked") await markDisconnected(db, mailbox.id);
        request.log.warn({ code: error.code, mailboxId: mailbox.id }, "body fetch failed");
      }
    }
    // Without the provider, each message shows its stored preview.
    bodies ??= new Map(messages.map((m) => [m.id, reader.messagePreview(m)]));
    const extras = await reader.extrasOf([id]);
    return reader.toThread(row.t, row.c, messages, bodies, extras.get(id));
  });

  app.patch("/threads", { preHandler: requireSession }, async (request) => {
    const { ids, patch } = PatchBody.parse(request.body);
    const userId = request.session!.userId;
    const changed = await applyThreadPatch(db, redis, userId, ids, patch);
    // A snooze or a status set by hand changes when the thread's timers fire.
    await recheckThreads(db, changed.ids, new Date());
    await sendToProvider(redis, opts.actionQueue, changed.jobs);
    return reader.byIds(userId, changed.ids);
  });

  /**
   * "Not a newsletter", "It's actually a task", or "Yes" to "Is this a task?": applies the
   * change like an edit, and keeps it as an example for this user's classifier only.
   */
  app.post("/threads/:id/correction", { preHandler: requireSession }, async (request) => {
    const { id } = IdParams.parse(request.params);
    const correction = CorrectionSchema.parse(request.body);
    const userId = request.session!.userId;
    const patch = correction.to.kind === "status" ? { status: correction.to.value } : { type: correction.to.value };
    const changed = await applyThreadPatch(db, redis, userId, [id], patch);
    if (changed.ids.length === 0) throw new HttpError(404, "not_found", "That conversation isn't here any more.");
    if (correction.to.kind === "type") {
      // The user decided, so the classifier's doubt no longer applies.
      await db
        .update(schema.classifications)
        .set({ unsure: false, confidence: 1, source: "user", ...sealReason(config.contentKeys, id, "You chose this category.") })
        .where(eq(schema.classifications.threadId, id));
    }
    await recheckThreads(db, [id], new Date());
    await recordCorrection(db, userId, id, correction);
    await sendToProvider(redis, opts.actionQueue, changed.jobs);
    const [thread] = await reader.byIds(userId, [id]);
    return thread;
  });

  app.patch("/threads/:id/action-items/:itemId", { preHandler: requireSession }, async (request, reply) => {
    const { id, itemId } = ActionItemParams.parse(request.params);
    const { done } = ActionItemBody.parse(request.body);
    const updated = await db
      .update(schema.actionItems)
      .set({ done })
      .where(
        and(
          eq(schema.actionItems.id, itemId),
          eq(schema.actionItems.threadId, id),
          eq(schema.actionItems.userId, request.session!.userId),
        ),
      )
      .returning({ id: schema.actionItems.id });
    if (updated.length === 0) throw new HttpError(404, "not_found", "That action item isn't here any more.");
    return reply.code(204).send();
  });

  app.post("/threads/restore", { preHandler: requireSession }, async (request) => {
    const { ids } = RestoreBody.parse(request.body);
    const { restored, jobs } = await restoreThreads(db, redis, request.session!.userId, ids);
    await recheckThreads(db, restored, new Date());
    await sendToProvider(redis, opts.actionQueue, jobs);
    return { restored };
  });
}
