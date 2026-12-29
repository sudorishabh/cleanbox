import {
  classifyWithAi,
  type AiClassification,
  type AiConfig,
  type AiFeature,
  type CallInfo,
  type ClassifyMessage,
  type CorrectionExample,
  type LlmProvider,
} from "@clearbox/ai";
import { schema, type Database } from "@clearbox/db";
import { sealActionItem, sealMeeting, sealReason } from "@clearbox/db/sealed";
import {
  detectStatus,
  nextStatusChangeAt,
  toEmailType,
  type EmailType,
  type PriorityLevel,
} from "@clearbox/shared";
import { decryptField, fieldAad, type KeyRing } from "@clearbox/shared/crypto";
import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { v7 as uuidv7 } from "uuid";
import { getBodies } from "./bodies";
import { adjustPriority } from "./classify";
import { publishEvent } from "./events";
import { openFollowUps } from "./follow-ups";
import type { SyncDeps } from "./sync";
import { loadMailbox } from "./sync";
import { statusInputOf } from "./timers";
import { validZone } from "./zone";

export interface ClassifyDeps extends SyncDeps {
  redis: Redis;
  llm: LlmProvider;
  ai: AiConfig;
  bodyTtlSeconds: number;
}

/** Ids only, like every job payload. */
export interface ClassifyJob {
  threadId: string;
  mailboxId: string;
  userId: string;
  /** Part of a first sync or resync: counted in "Sorting with AI" progress. */
  backfill?: boolean;
}

export type ClassifyOutcome =
  /** The AI's answer is stored. */
  | "classified"
  /** The model refused, was cut off or answered outside the schema: marked Unsure. */
  | "unsure"
  /** Today's token cap is reached: marked Unsure, sorted by signals. */
  | "limit"
  /** A newer message arrived during the call; its own job will classify it. */
  | "stale"
  /** Nothing to do: gone, disconnected, already classified, or AI switched off. */
  | "skipped";

const DAY_MS = 86_400_000;
const LIMIT_REASON = "Sorted without AI: today's AI limit is reached.";
const UNSURE_REASON = "Clearbox couldn't sort this one with confidence.";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

function open(keys: KeyRing, table: "threads" | "messages", id: string, column: string, value: Buffer, version: number) {
  return decryptField(keys, { keyVersion: version, value }, fieldAad(table, id, column));
}

/** The Phase 1 settings switches the server can see; missing means on. */
async function aiSwitches(db: Database, userId: string) {
  const [row] = await db.select({ data: schema.settings.data }).from(schema.settings).where(eq(schema.settings.userId, userId));
  const ai = (row?.data?.ai ?? {}) as Record<string, unknown>;
  const days = row?.data?.defaultFollowUpDays;
  return {
    autoCategorize: ai.autoCategorize !== false,
    priorityScoring: ai.priorityScoring !== false,
    meetingExtraction: ai.meetingExtraction !== false,
    followUpDays: typeof days === "number" && days > 0 ? days : 3,
  };
}

/** Input plus output tokens the user's AI calls used today (UTC). */
export async function tokensUsedToday(db: Database, userId: string, now: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`coalesce(sum(${schema.aiUsage.inputTokens} + ${schema.aiUsage.outputTokens}), 0)::bigint` })
    .from(schema.aiUsage)
    .where(and(eq(schema.aiUsage.userId, userId), eq(schema.aiUsage.day, utcDay(now))));
  return Number(row?.n ?? 0);
}

/** Adds one call to ai_usage (design §5): tokens by kind and latency, per user, day, feature and model. */
export async function recordUsage(db: Database, userId: string, now: Date, feature: AiFeature, call: CallInfo) {
  const u = schema.aiUsage;
  await db
    .insert(u)
    .values({
      userId,
      day: utcDay(now),
      feature,
      model: call.model,
      requests: 1,
      inputTokens: call.usage.inputTokens,
      cachedTokens: call.usage.cachedTokens,
      outputTokens: call.usage.outputTokens,
      reasoningTokens: call.usage.reasoningTokens,
      latencyMsTotal: call.latencyMs,
    })
    .onConflictDoUpdate({
      target: [u.userId, u.day, u.feature, u.model],
      set: {
        requests: sql`${u.requests} + 1`,
        inputTokens: sql`${u.inputTokens} + ${call.usage.inputTokens}`,
        cachedTokens: sql`${u.cachedTokens} + ${call.usage.cachedTokens}`,
        outputTokens: sql`${u.outputTokens} + ${call.usage.outputTokens}`,
        reasoningTokens: sql`${u.reasoningTokens} + ${call.usage.reasoningTokens}`,
        latencyMsTotal: sql`${u.latencyMsTotal} + ${call.latencyMs}`,
      },
    });
}

/**
 * The user's 20 most recent corrections (§9, decision 4), only this user's. Subject and
 * preview come from the message while it exists; after that the example is domain-only.
 */
export async function correctionsFor(db: Database, contentKeys: KeyRing, userId: string): Promise<CorrectionExample[]> {
  const f = schema.aiFeedback;
  const m = schema.messages;
  const rows = await db
    .select({ feedback: f, message: { id: m.id, subjectEnc: m.subjectEnc, previewEnc: m.previewEnc, version: m.contentKeyVersion } })
    .from(f)
    .leftJoin(m, eq(m.id, f.messageId))
    .where(eq(f.userId, userId))
    .orderBy(desc(f.createdAt))
    .limit(20);
  return rows.map(({ feedback, message }) => {
    let subject: string | null = null;
    let preview: string | null = null;
    if (message) {
      try {
        subject = open(contentKeys, "messages", message.id, "subject_enc", message.subjectEnc, message.version);
        preview = open(contentKeys, "messages", message.id, "preview_enc", message.previewEnc, message.version);
      } catch {
        // A retired key: fall back to the domain-only example.
      }
    }
    return { senderDomain: feedback.senderDomain, subject, preview, field: feedback.field, from: feedback.fromValue, to: feedback.toValue };
  });
}

/** How many messages the user sent this sender in the last 180 days, for priority. */
async function repliesTo(db: Database, userId: string, email: string, now: Date): Promise<number> {
  const m = schema.messages;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(m)
    .where(
      and(
        eq(m.userId, userId),
        eq(m.isFromMe, true),
        gte(m.sentAt, new Date(now.getTime() - 180 * DAY_MS)),
        sql`${m.toRecipients} @> ${JSON.stringify([{ email }])}::jsonb`,
      ),
    );
  return row?.n ?? 0;
}

async function lastMessageId(tx: Tx | Database, threadId: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(eq(schema.messages.threadId, threadId))
    .orderBy(desc(schema.messages.sentAt), desc(schema.messages.id))
    .limit(1);
  return row?.id;
}

/**
 * Marks a thread Unsure while keeping its signal-based sort. With `model`, the mark holds
 * until a new message (an answer was billed); without it, the next sync of the thread
 * tries again, so a capped day or an outage heals on its own.
 */
async function markUnsure(
  db: Database,
  keys: KeyRing,
  threadId: string,
  reason: string,
  model: string | null,
  messageId?: string,
) {
  await db
    .update(schema.classifications)
    .set({
      unsure: true,
      ...sealReason(keys, threadId, reason),
      ...(model ? { model, classifiedMessageId: messageId, source: "ai" as const } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.classifications.threadId, threadId), eq(schema.classifications.userLockedType, false)));
}

/** Writes an answer for the thread's current last message. Returns false when it's no longer the last. */
async function applyAnswer(
  deps: ClassifyDeps,
  job: ClassifyJob,
  answeredMessageId: string,
  result: AiClassification & { ok: true },
  switches: Awaited<ReturnType<typeof aiSwitches>>,
  lastSender: string,
  now: Date,
): Promise<boolean> {
  const out = result.output;
  const replies = await repliesTo(deps.db, job.userId, lastSender, now);
  return deps.db.transaction(async (tx) => {
    const [thread] = await tx.select().from(schema.threads).where(eq(schema.threads.id, job.threadId)).for("update");
    const [c] = await tx.select().from(schema.classifications).where(eq(schema.classifications.threadId, job.threadId));
    if (!thread || !c || (await lastMessageId(tx, job.threadId)) !== answeredMessageId) return false;

    const type: EmailType | null = c.userLockedType ? ((c.type as EmailType | null) ?? null) : toEmailType(out.type);
    const dueWithin48h = out.action_items.some((a) => {
      if (!a.due) return false;
      const due = Date.parse(a.due);
      return due >= now.getTime() - DAY_MS && due <= now.getTime() + 2 * DAY_MS;
    });
    const priority = switches.priorityScoring
      ? adjustPriority(out.priority, { vipSender: false, dueWithin48h, repliesToSender: replies })
      : { level: c.priorityLevel as PriorityLevel, score: c.priorityScore, reasons: c.priorityReasons };

    const followUp = (await openFollowUps(tx, [job.threadId])).get(job.threadId);
    const statusInput = statusInputOf(
      thread,
      { ...c, responseExpectation: out.response_expectation },
      followUp?.dueAt ?? null,
      switches.followUpDays,
      now,
    );
    await tx
      .update(schema.classifications)
      .set({
        status: detectStatus(statusInput),
        nextCheckAt: nextStatusChangeAt(statusInput),
        type,
        responseExpectation: out.response_expectation,
        ...(c.userLockedPriority ? {} : { priorityLevel: priority.level, priorityScore: priority.score, priorityReasons: priority.reasons }),
        confidence: c.userLockedType ? 1 : out.confidence,
        // A type the user chose keeps its reason.
        ...(c.userLockedType ? {} : sealReason(deps.contentKeys, job.threadId, out.reason)),
        unsure: !c.userLockedType && out.confidence < deps.ai.unsureThreshold,
        source: c.userLockedType ? "user" : "ai",
        model: result.call.model,
        classifiedMessageId: answeredMessageId,
        updatedAt: now,
      })
      .where(eq(schema.classifications.threadId, job.threadId));

    // The AI's action items and meeting describe the last message, so a new answer replaces them.
    await tx.delete(schema.actionItems).where(and(eq(schema.actionItems.threadId, job.threadId), eq(schema.actionItems.source, "ai")));
    if (out.action_items.length > 0) {
      await tx.insert(schema.actionItems).values(
        out.action_items.map((a) => {
          const id = uuidv7();
          return {
            id,
            userId: job.userId,
            threadId: job.threadId,
            ...sealActionItem(deps.contentKeys, id, a.text),
            dueAt: a.due ? new Date(a.due) : null,
            source: "ai" as const,
          };
        }),
      );
    }
    await tx.delete(schema.meetings).where(and(eq(schema.meetings.threadId, job.threadId), eq(schema.meetings.source, "ai")));
    // An invitation's own details are better than what the model reads from the text.
    const [fromInvitation] = await tx
      .select({ id: schema.meetings.id })
      .from(schema.meetings)
      .where(and(eq(schema.meetings.threadId, job.threadId), eq(schema.meetings.source, "ical")))
      .limit(1);
    if (switches.meetingExtraction && !fromInvitation && out.meeting && (type === "meeting" || type === "event")) {
      const [last] = await tx
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.id, answeredMessageId));
      if (last) {
        const id = uuidv7();
        await tx.insert(schema.meetings).values({
          id,
          userId: job.userId,
          threadId: job.threadId,
          mailboxId: job.mailboxId,
          kind: type,
          change: out.meeting.change,
          ...sealMeeting(deps.contentKeys, id, { title: out.meeting.title, location: out.meeting.location, joinUrl: out.meeting.join_url }),
          startAt: new Date(out.meeting.start),
          endAt: new Date(out.meeting.end),
          allDay: out.meeting.all_day,
          organizer: { name: last.fromName ?? last.fromEmail, email: last.fromEmail },
          attendees: [...last.toRecipients, ...last.ccRecipients],
          rsvp: "needs_action",
          source: "ai",
        });
      }
    }
    return true;
  });
}

/**
 * Classifies one thread with the model (design §5, step 3). Rules and signals already
 * sorted it during sync; this fills in what they couldn't. Transport failures throw
 * LlmError for the queue to retry; an answer that can't be used marks the thread Unsure.
 */
export async function runClassifyJob(deps: ClassifyDeps, job: ClassifyJob): Promise<ClassifyOutcome> {
  // A message that arrives while this job runs is deduplicated into it, so a stale answer
  // means trying again here: nothing else will queue that message.
  let outcome: ClassifyOutcome = "stale";
  for (let tries = 0; tries < 3 && outcome === "stale"; tries++) outcome = await classifyOnce(deps, job);
  return outcome;
}

async function classifyOnce(deps: ClassifyDeps, job: ClassifyJob): Promise<ClassifyOutcome> {
  const now = deps.now?.() ?? new Date();
  const [row] = await deps.db
    .select({ thread: schema.threads, c: schema.classifications })
    .from(schema.threads)
    .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
    .where(eq(schema.threads.id, job.threadId));
  if (!row) return "skipped";
  const { thread, c } = row;

  const messages = await deps.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.threadId, thread.id))
    .orderBy(asc(schema.messages.sentAt), asc(schema.messages.id));
  const last = messages[messages.length - 1];
  if (!last || (c.model && c.classifiedMessageId === last.id)) return "skipped";

  const switches = await aiSwitches(deps.db, job.userId);
  if (!switches.autoCategorize) return "skipped";

  const limit = deps.ai.dailyTokenLimitPerUser;
  if (limit !== undefined && (await tokensUsedToday(deps.db, job.userId, now)) >= limit) {
    await markUnsure(deps.db, deps.contentKeys, thread.id, LIMIT_REASON, null);
    return "limit";
  }

  const loaded = await loadMailbox(deps, job.mailboxId);
  if (loaded.stopped) return "skipped";

  const recent = messages.slice(-2);
  const bodies = await getBodies(
    { redis: deps.redis, contentKeys: deps.contentKeys, provider: loaded.provider, ttlSeconds: deps.bodyTtlSeconds },
    loaded.ctx,
    recent.map((m) => ({ id: m.id, providerMessageId: m.providerMessageId })),
  );
  const [user] = await deps.db
    .select({ name: schema.users.name, email: schema.users.email, timezone: schema.users.timezone })
    .from(schema.users)
    .where(eq(schema.users.id, job.userId));
  const addresses = (
    await deps.db.select({ email: schema.mailboxes.email }).from(schema.mailboxes).where(eq(schema.mailboxes.userId, job.userId))
  ).map((m) => m.email);

  const toClassify: ClassifyMessage[] = recent.map((m) => ({
    from: { name: m.fromName, email: m.fromEmail },
    to: m.toRecipients,
    cc: m.ccRecipients,
    sentAt: m.sentAt,
    fromMe: m.isFromMe,
    text: bodies.get(m.id) || open(deps.contentKeys, "messages", m.id, "preview_enc", m.previewEnc, m.contentKeyVersion),
    listUnsubscribe: Boolean(m.listUnsubscribe),
    hasCalendarPart: m.hasCalendarPart,
  }));

  const result = await classifyWithAi(
    deps.llm,
    { model: deps.ai.fast.model, effort: deps.ai.fast.effort },
    {
      name: user?.name ?? user?.email ?? loaded.mailbox.email,
      addresses: addresses.length ? addresses : [loaded.mailbox.email],
      // Relative dates ("Friday at 3") are read in the user's zone, set from their browser.
      timeZone: validZone(user?.timezone),
      today: now,
      vipSenders: [],
    },
    await correctionsFor(deps.db, deps.contentKeys, job.userId),
    {
      subject: open(deps.contentKeys, "threads", thread.id, "subject_enc", thread.subjectEnc, thread.contentKeyVersion),
      messages: toClassify,
    },
  );
  await recordUsage(deps.db, job.userId, now, "classify", result.call);

  let outcome: ClassifyOutcome;
  if (result.ok) {
    const lastSender = last.isFromMe ? (last.toRecipients[0]?.email ?? "") : last.fromEmail;
    outcome = (await applyAnswer(deps, job, last.id, result, switches, lastSender, now)) ? "classified" : "stale";
  } else if ((await lastMessageId(deps.db, thread.id)) !== last.id) {
    outcome = "stale";
  } else {
    await markUnsure(deps.db, deps.contentKeys, thread.id, UNSURE_REASON, result.call.model, last.id);
    outcome = "unsure";
  }
  if (outcome !== "stale") {
    await publishEvent(deps.redis, job.userId, { type: "threads.changed", threadIds: [thread.id], removedIds: [] });
  }
  return outcome;
}

/** After the last retry (an outage, or a key OpenAI refused): Unsure until the thread changes. */
export async function failClassifyJob(deps: Pick<ClassifyDeps, "db" | "redis" | "contentKeys">, job: ClassifyJob) {
  await markUnsure(deps.db, deps.contentKeys, job.threadId, UNSURE_REASON, null);
  await publishEvent(deps.redis, job.userId, { type: "threads.changed", threadIds: [job.threadId], removedIds: [] });
}

// ---------- "Sorting with AI" progress for a first sync ----------

const progressKey = (mailboxId: string) => `cb:ai:progress:${mailboxId}`;
const PROGRESS_TTL_SECONDS = 2 * 86_400;

/** Counts threads a first sync or resync queued for AI. */
export async function countBackfill(redis: Redis, mailboxId: string, queued: number) {
  if (queued <= 0) return;
  await redis.multi().hincrby(progressKey(mailboxId), "total", queued).expire(progressKey(mailboxId), PROGRESS_TTL_SECONDS).exec();
}

/** Counts one backfill job finished, whatever its outcome. */
export async function countBackfillDone(redis: Redis, mailboxId: string) {
  await redis.hincrby(progressKey(mailboxId), "done", 1);
}

/** How far AI sorting of a first sync has got; null when nothing is left. */
export async function aiProgress(redis: Redis, mailboxId: string): Promise<{ done: number; total: number } | null> {
  const raw = await redis.hgetall(progressKey(mailboxId));
  const total = Number(raw.total ?? 0);
  const done = Math.min(Number(raw.done ?? 0), total);
  if (total === 0 || done >= total) {
    if (total > 0) await redis.del(progressKey(mailboxId));
    return null;
  }
  return { done, total };
}

/** Forgets progress, e.g. when the mailbox is disconnected. */
export async function forgetAiProgress(redis: Redis, mailboxId: string) {
  await redis.del(progressKey(mailboxId));
}
