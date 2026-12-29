import {
  draftNudge,
  draftReply,
  greetingFor,
  parseSearch,
  rewriteText,
  suggestReplies,
  summarizeThread,
  worthSummarizing,
  writeBriefing,
  type AiConfig,
  type BriefingFacts,
  type ClassifyMessage,
  type ClassifyThreadInput,
  type FeatureResult,
  type FeatureUser,
  type LlmProvider,
  type RewriteMode,
} from "@clearbox/ai";
import { schema, type Database } from "@clearbox/db";
import { openMeeting, openReason } from "@clearbox/db/sealed";
import { zonedDayStart, type DailyBriefing, type NamedRef, type ReplyTone, type ThreadFilter } from "@clearbox/shared";
import { decryptField, encryptField, fieldAad, type KeyRing } from "@clearbox/shared/crypto";
import { and, asc, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { ProviderError } from "@clearbox/providers";
import { createHash } from "node:crypto";
import { recordUsage, tokensUsedToday } from "./ai";
import { getBodies } from "./bodies";
import { loadMailbox, type SyncDeps } from "./sync";
import { validZone } from "./zone";

/**
 * The on-demand AI features (design §5): summaries, smart replies, drafts, rewrites,
 * search parsing and the daily briefing. Each checks the user's daily token limit first,
 * records its usage, and caches what it can, encrypted, until the thread changes.
 */
export interface AssistDeps extends SyncDeps {
  redis: Redis;
  llm: LlmProvider;
  ai: AiConfig;
  bodyTtlSeconds: number;
}

/** Why an on-demand feature gave no answer. Messages are for people; none holds content. */
export class AssistError extends Error {
  constructor(
    readonly code: "limit" | "no_answer" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "AssistError";
  }
}

const LIMIT_MESSAGE = "Daily AI limit reached. AI features are back tomorrow.";
const NO_ANSWER_MESSAGE = "Clearbox couldn't get a usable answer from the AI. Try again.";

/** Summaries and smart replies are kept this long at most, and until the next message. */
export const ASSIST_CACHE_TTL_SECONDS = 7 * 86_400;
/** Briefings older than this are deleted (design §3: the last 7 days are kept). */
export const BRIEFING_KEEP_DAYS = 7;

// ---------- Small helpers ----------

const nowOf = (deps: Pick<SyncDeps, "now">) => deps.now?.() ?? new Date();

function open(keys: KeyRing, table: "threads" | "messages", id: string, column: string, value: Buffer, version: number) {
  return decryptField(keys, { keyVersion: version, value }, fieldAad(table, id, column));
}

function seal(keys: KeyRing, value: unknown, aadId: string): string {
  const sealed = encryptField(keys, JSON.stringify(value), fieldAad("ai_cache", aadId, "value"));
  return `${sealed.keyVersion}:${sealed.value.toString("base64")}`;
}

function unseal<T>(keys: KeyRing, stored: string | null, aadId: string): T | undefined {
  const sep = stored?.indexOf(":") ?? -1;
  if (!stored || sep <= 0) return undefined;
  try {
    const text = decryptField(keys, { keyVersion: Number(stored.slice(0, sep)), value: Buffer.from(stored.slice(sep + 1), "base64") }, fieldAad("ai_cache", aadId, "value"));
    return JSON.parse(text) as T;
  } catch {
    return undefined; // a retired key or a damaged entry: ask again
  }
}

async function cached<T>(deps: AssistDeps, key: string, ttlSeconds: number, make: () => Promise<T>): Promise<T> {
  const hit = unseal<T>(deps.contentKeys, await deps.redis.get(key), key);
  if (hit !== undefined) return hit;
  const value = await make();
  await deps.redis.set(key, seal(deps.contentKeys, value, key), "EX", ttlSeconds);
  return value;
}

async function underLimit(deps: AssistDeps, userId: string, now: Date) {
  const limit = deps.ai.dailyTokenLimitPerUser;
  if (limit !== undefined && (await tokensUsedToday(deps.db, userId, now)) >= limit) throw new AssistError("limit", LIMIT_MESSAGE);
}

/** Records the call, then gives the output or a clear error. Never retried here. */
async function settle<T>(deps: AssistDeps, userId: string, now: Date, feature: Parameters<typeof recordUsage>[3], result: FeatureResult<T>): Promise<T> {
  await recordUsage(deps.db, userId, now, feature, result.call);
  if (!result.ok) throw new AssistError("no_answer", NO_ANSWER_MESSAGE);
  return result.output;
}

/** The user as prompts see them: name and time zone. */
export async function featureUser(db: Database, userId: string): Promise<FeatureUser> {
  const [user] = await db
    .select({ name: schema.users.name, email: schema.users.email, timezone: schema.users.timezone })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  return { name: user?.name || user?.email || "", timeZone: validZone(user?.timezone) };
}

const localDay = (timeZone: string, d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

// ---------- Threads ----------

interface LoadedThread {
  threadId: string;
  lastMessageId: string;
  input: ClassifyThreadInput;
}

/**
 * The user's thread with the bodies of its last `maxMessages` messages, from the short-lived
 * body cache. A disconnected mailbox falls back to the stored previews.
 */
async function loadThread(deps: AssistDeps, userId: string, threadId: string, maxMessages: number): Promise<LoadedThread> {
  const [thread] = await deps.db
    .select()
    .from(schema.threads)
    .where(and(eq(schema.threads.id, threadId), eq(schema.threads.userId, userId)));
  if (!thread) throw new AssistError("not_found", "That conversation isn't here any more.");
  const all = await deps.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.threadId, thread.id))
    .orderBy(asc(schema.messages.sentAt), asc(schema.messages.id));
  const recent = all.slice(-maxMessages);
  const last = recent[recent.length - 1];
  if (!last) throw new AssistError("not_found", "That conversation has no messages yet.");

  let bodies = new Map<string, string>();
  const loaded = await loadMailbox(deps, thread.mailboxId);
  if (!loaded.stopped) {
    try {
      bodies = await getBodies(
        { redis: deps.redis, contentKeys: deps.contentKeys, provider: loaded.provider, ttlSeconds: deps.bodyTtlSeconds },
        loaded.ctx,
        recent.map((m) => ({ id: m.id, providerMessageId: m.providerMessageId })),
      );
    } catch (error) {
      // The provider is unreachable or the grant was revoked: work from the stored previews.
      if (!(error instanceof ProviderError)) throw error;
    }
  }
  const messages: ClassifyMessage[] = recent.map((m) => ({
    from: { name: m.fromName, email: m.fromEmail },
    to: m.toRecipients,
    cc: m.ccRecipients,
    sentAt: m.sentAt,
    fromMe: m.isFromMe,
    text: bodies.get(m.id) || open(deps.contentKeys, "messages", m.id, "preview_enc", m.previewEnc, m.contentKeyVersion),
    listUnsubscribe: Boolean(m.listUnsubscribe),
    hasCalendarPart: m.hasCalendarPart,
  }));
  const subject = open(deps.contentKeys, "threads", thread.id, "subject_enc", thread.subjectEnc, thread.contentKeyVersion);
  return { threadId: thread.id, lastMessageId: last.id, input: { subject, messages } };
}

const fast = (ai: AiConfig) => ({ model: ai.fast.model, effort: ai.fast.effort });
const strong = (ai: AiConfig) => ({ model: ai.strong.model, effort: ai.strong.effort });

/**
 * The thread's summary, or null when it's too short to need one (no call is made).
 * Kept until the next message.
 */
export async function threadSummary(deps: AssistDeps, userId: string, threadId: string): Promise<string | null> {
  const now = nowOf(deps);
  const thread = await loadThread(deps, userId, threadId, 6);
  if (!worthSummarizing(thread.input)) return null;
  const key = `cb:ai:summary:${thread.threadId}:${thread.lastMessageId}`;
  return cached(deps, key, ASSIST_CACHE_TTL_SECONDS, async () => {
    await underLimit(deps, userId, now);
    const user = await featureUser(deps.db, userId);
    return settle(deps, userId, now, "summary", await summarizeThread(deps.llm, fast(deps.ai), user, thread.input));
  });
}

/** Three one-tap replies to the last message, in the user's tone. Kept until the next message. */
export async function threadSmartReplies(deps: AssistDeps, userId: string, threadId: string, tone: ReplyTone): Promise<[string, string, string]> {
  const now = nowOf(deps);
  const thread = await loadThread(deps, userId, threadId, 1);
  const key = `cb:ai:replies:${thread.threadId}:${thread.lastMessageId}:${tone}`;
  return cached(deps, key, ASSIST_CACHE_TTL_SECONDS, async () => {
    await underLimit(deps, userId, now);
    const user = await featureUser(deps.db, userId);
    return settle(deps, userId, now, "smart_replies", await suggestReplies(deps.llm, fast(deps.ai), user, thread.input, tone));
  });
}

/** A full reply, drafted fresh each time. */
export async function threadDraftReply(deps: AssistDeps, userId: string, threadId: string, tone: ReplyTone): Promise<string> {
  const now = nowOf(deps);
  await underLimit(deps, userId, now);
  const thread = await loadThread(deps, userId, threadId, 3);
  const user = await featureUser(deps.db, userId);
  return settle(deps, userId, now, "draft", await draftReply(deps.llm, strong(deps.ai), user, thread.input, tone));
}

/**
 * A drafted nudge for a follow-up that's due or pending: the user reviews it in the
 * composer. Not kept or cached.
 */
export async function followUpNudge(deps: AssistDeps, userId: string, followUpId: string, tone: ReplyTone): Promise<string> {
  const now = nowOf(deps);
  const [followUp] = await deps.db
    .select({ threadId: schema.followUps.threadId, waitingOn: schema.followUps.waitingOn })
    .from(schema.followUps)
    .where(and(eq(schema.followUps.id, followUpId), eq(schema.followUps.userId, userId), ne(schema.followUps.state, "resolved")));
  if (!followUp) throw new AssistError("not_found", "That follow-up isn't open any more.");
  await underLimit(deps, userId, now);
  const thread = await loadThread(deps, userId, followUp.threadId, 3);
  const user = await featureUser(deps.db, userId);
  const result = await draftNudge(deps.llm, strong(deps.ai), user, thread.input, { tone, waitingOn: followUp.waitingOn.name });
  return settle(deps, userId, now, "nudge", result);
}

/** The composer's rewrite tools. The text is the user's own and is not kept. */
export async function rewriteForUser(deps: AssistDeps, userId: string, text: string, mode: RewriteMode): Promise<string> {
  const now = nowOf(deps);
  await underLimit(deps, userId, now);
  return settle(deps, userId, now, "rewrite", await rewriteText(deps.llm, strong(deps.ai), text, mode));
}

// ---------- Search ----------

/**
 * Plain-language search to a filter (design §5). The model sees the query, today's date and
 * the names of the user's accounts and labels; ids are matched afterwards. Cached per user,
 * query and day.
 */
export async function parseSearchForUser(deps: AssistDeps, userId: string, text: string, labels: NamedRef[]): Promise<ThreadFilter> {
  const now = nowOf(deps);
  const user = await featureUser(deps.db, userId);
  const mailboxes = await deps.db
    .select({ id: schema.mailboxes.id, displayName: schema.mailboxes.displayName, email: schema.mailboxes.email })
    .from(schema.mailboxes)
    .where(and(eq(schema.mailboxes.userId, userId), ne(schema.mailboxes.syncState, "disconnected")));
  // An account can be named by its display name or its address.
  const accounts = mailboxes.flatMap((m) => [{ id: m.id, name: m.displayName }, { id: m.id, name: m.email }]);
  const day = localDay(user.timeZone, now);
  const digest = createHash("sha256")
    .update(JSON.stringify([day, user.timeZone, text.trim().toLowerCase(), accounts, labels]))
    .digest("hex");
  const key = `cb:ai:search:${userId}:${digest}`;
  return cached(deps, key, 86_400, async () => {
    await underLimit(deps, userId, now);
    const ctx = { timeZone: user.timeZone, now, accounts, labels };
    const filter = await settle(deps, userId, now, "search", await parseSearch(deps.llm, { model: deps.ai.search.model, effort: deps.ai.search.effort }, text, ctx));
    return dedupeAccounts(filter);
  });
}

const dedupeAccounts = (filter: ThreadFilter): ThreadFilter =>
  filter.accountIds ? { ...filter, accountIds: [...new Set(filter.accountIds)] } : filter;

// ---------- Daily briefing ----------

interface StoredBriefing {
  v: number;
  c: string;
}

const briefingAad = (userId: string, day: string) => fieldAad("briefings", `${userId}:${day}`, "content");

/** A stored briefing's text, or null when its key was retired. */
export function openBriefing(keys: KeyRing, row: typeof schema.briefings.$inferSelect): DailyBriefing | null {
  const stored = row.content as unknown as StoredBriefing;
  try {
    const text = decryptField(keys, { keyVersion: stored.v, value: Buffer.from(stored.c, "base64") }, briefingAad(row.userId, row.forDate));
    return JSON.parse(text) as DailyBriefing;
  } catch {
    return null;
  }
}

/**
 * Today's briefing in the user's time zone: read from the database, or written now from
 * metadata Clearbox already has (counts, top threads' subjects and reasons, today's meetings)
 * and stored encrypted. One a day; older ones are purged.
 */
export async function briefingForUser(deps: AssistDeps, userId: string): Promise<DailyBriefing> {
  const now = nowOf(deps);
  const user = await featureUser(deps.db, userId);
  const day = localDay(user.timeZone, now);
  const [row] = await deps.db
    .select()
    .from(schema.briefings)
    .where(and(eq(schema.briefings.userId, userId), eq(schema.briefings.forDate, day)));
  // A briefing sealed with a retired key is written again below.
  const stored = row && openBriefing(deps.contentKeys, row);
  if (stored) return stored;

  await underLimit(deps, userId, now);
  const facts = await briefingFacts(deps, userId, user, now, day);
  const paragraphs = await settle(deps, userId, now, "briefing", await writeBriefing(deps.llm, fast(deps.ai), facts));
  const briefing: DailyBriefing = { generatedAt: now.toISOString(), greeting: greetingFor(user, now), paragraphs };
  const sealed = encryptField(deps.contentKeys, JSON.stringify(briefing), briefingAad(userId, day));
  const content = { v: sealed.keyVersion, c: sealed.value.toString("base64") } satisfies StoredBriefing;
  await deps.db
    .insert(schema.briefings)
    .values({ userId, forDate: day, content, generatedAt: now })
    .onConflictDoUpdate({ target: [schema.briefings.userId, schema.briefings.forDate], set: { content, generatedAt: now } });
  return briefing;
}

const PRIORITY_RANK = sql`case ${schema.classifications.priorityLevel} when 'high' then 0 when 'medium' then 1 else 2 end`;
const STATUS_RANK = sql`case ${schema.classifications.status} when 'needs_reply' then 0 when 'follow_up_due' then 1 when 'waiting' then 2 else 3 end`;

async function briefingFacts(deps: AssistDeps, userId: string, user: FeatureUser, now: Date, day: string): Promise<BriefingFacts> {
  const t = schema.threads;
  const c = schema.classifications;
  const inbox = and(eq(t.userId, userId), eq(t.inInbox, true), eq(t.providerSpam, false));
  const [counts] = await deps.db
    .select({
      needsReply: sql<number>`count(*) filter (where ${c.status} = 'needs_reply')::int`,
      waiting: sql<number>`count(*) filter (where ${c.status} = 'waiting')::int`,
      followUpDue: sql<number>`count(*) filter (where ${c.status} = 'follow_up_due')::int`,
      highPriority: sql<number>`count(*) filter (where ${c.priorityLevel} = 'high' and ${c.status} <> 'done')::int`,
      unread: sql<number>`count(*) filter (where ${t.unread})::int`,
    })
    .from(t)
    .innerJoin(c, eq(c.threadId, t.id))
    .where(inbox);

  const top = await deps.db
    .select({ thread: t, status: c.status, priority: c.priorityLevel, reason: { threadId: c.threadId, reasonEnc: c.reasonEnc, contentKeyVersion: c.contentKeyVersion } })
    .from(t)
    .innerJoin(c, eq(c.threadId, t.id))
    .where(and(inbox, inArray(c.status, ["needs_reply", "follow_up_due", "waiting"])))
    .orderBy(STATUS_RANK, PRIORITY_RANK, desc(t.lastMessageAt))
    .limit(8);
  const senders = await lastSenders(deps.db, top.map((r) => r.thread.id));

  const dayStart = zonedDayStart(day, user.timeZone) ?? now;
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const meetings = await deps.db
    .select()
    .from(schema.meetings)
    .where(
      and(
        eq(schema.meetings.userId, userId),
        lt(schema.meetings.startAt, dayEnd),
        gte(schema.meetings.endAt, dayStart),
        ne(schema.meetings.change, "cancellation"),
      ),
    )
    .orderBy(asc(schema.meetings.startAt))
    .limit(8);

  return {
    user,
    now,
    counts: counts ?? { needsReply: 0, waiting: 0, followUpDue: 0, highPriority: 0, unread: 0 },
    threads: top.map((r) => ({
      status: r.status,
      priority: r.priority,
      from: senders.get(r.thread.id) ?? "",
      subject: subjectOf(deps.contentKeys, r.thread),
      reason: openReason(deps.contentKeys, r.reason),
    })),
    meetings: meetings.map((m) => {
      const { title, location } = openMeeting(deps.contentKeys, m);
      return { title, start: m.startAt, end: m.endAt, allDay: m.allDay, location };
    }),
  };
}

function subjectOf(keys: KeyRing, thread: typeof schema.threads.$inferSelect): string {
  try {
    return open(keys, "threads", thread.id, "subject_enc", thread.subjectEnc, thread.contentKeyVersion);
  } catch {
    return "";
  }
}

/** The latest sender other than the user in each thread, by name if known. */
async function lastSenders(db: Database, threadIds: string[]): Promise<Map<string, string>> {
  if (threadIds.length === 0) return new Map();
  const m = schema.messages;
  const rows = await db
    .selectDistinctOn([m.threadId], { threadId: m.threadId, name: m.fromName, email: m.fromEmail })
    .from(m)
    .where(and(inArray(m.threadId, threadIds), eq(m.isFromMe, false)))
    .orderBy(m.threadId, desc(m.sentAt));
  return new Map(rows.map((r) => [r.threadId, r.name || r.email]));
}

/** Deletes briefings older than a week. */
export async function purgeBriefings(db: Database, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - BRIEFING_KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  const gone = await db.delete(schema.briefings).where(lt(schema.briefings.forDate, cutoff)).returning({ userId: schema.briefings.userId });
  return gone.length;
}

