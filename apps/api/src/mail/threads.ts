import { schema, type Database } from "@clearbox/db";
import { openActionItem } from "@clearbox/db/sealed";
import {
  ACTION_STATUSES,
  EMAIL_TYPES,
  type ActionStatus,
  type Counts,
  type EmailMessage,
  type EmailType,
  type PriorityLevel,
  type Thread,
} from "@clearbox/shared";
import { decryptField, fieldAad, type KeyRing } from "@clearbox/shared/crypto";
import { and, asc, desc, eq, exists, gte, ilike, inArray, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";

type ThreadRow = typeof schema.threads.$inferSelect;
type ClassificationRow = typeof schema.classifications.$inferSelect;
type MessageRow = typeof schema.messages.$inferSelect;
type ActionItemRow = typeof schema.actionItems.$inferSelect;

/** What a thread links to besides its messages. */
export interface ThreadExtras {
  actionItems: ActionItemRow[];
  followUpId?: string;
  meetingId?: string;
}

/** The list query, already validated. `providerMatches` is the result of a provider search, when there is a query. */
export interface ThreadQuery {
  accountIds?: string[];
  statuses?: ActionStatus[];
  types?: EmailType[];
  priorities?: PriorityLevel[];
  /** Labels and VIPs live in local settings until they move to the server; filtering by them finds nothing yet. */
  labelIds?: string[];
  vipOnly?: boolean;
  unreadOnly?: boolean;
  hasAttachment?: boolean;
  after?: Date;
  before?: Date;
  from?: string;
  searching: boolean;
  providerMatches?: { mailboxId: string; providerThreadIds: string[] }[];
  cursor?: { lastMessageAt: Date; id: string };
  limit: number;
}

export function encodeCursor(t: { lastMessageAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify([t.lastMessageAt.toISOString(), t.id])).toString("base64url");
}

export function decodeCursor(value: string): { lastMessageAt: Date; id: string } | null {
  try {
    const [at, id] = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as [string, string];
    const lastMessageAt = new Date(at);
    if (Number.isNaN(lastMessageAt.getTime()) || typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    return { lastMessageAt, id };
  } catch {
    return null;
  }
}

/** A LIKE pattern that matches the text literally. */
const containsPattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The same rules as the web app's matchesFilter: spam stays hidden unless asked for, done too unless searching or asking for spam. */
function conditions(userId: string, q: ThreadQuery): SQL[] {
  const t = schema.threads;
  const c = schema.classifications;
  const where: SQL[] = [eq(t.userId, userId)];

  const askedForSpam = q.types?.includes("spam") ?? false;
  if (!askedForSpam) where.push(or(isNull(c.type), ne(c.type, "spam"))!);
  // Spam is always done (it's out of the inbox), so asking for spam shows it anyway.
  if (!q.statuses?.includes("done") && !q.searching && !askedForSpam) where.push(ne(c.status, "done"));

  if (q.accountIds?.length) where.push(inArray(t.mailboxId, q.accountIds));
  if (q.statuses?.length) where.push(inArray(c.status, q.statuses));
  if (q.types?.length) where.push(inArray(c.type, q.types));
  if (q.priorities?.length) where.push(inArray(c.priorityLevel, q.priorities));
  if (q.labelIds?.length || q.vipOnly) where.push(sql`false`);
  if (q.unreadOnly) where.push(eq(t.unread, true));
  if (q.hasAttachment) where.push(eq(t.hasAttachments, true));
  if (q.after) where.push(gte(t.lastMessageAt, q.after));
  if (q.before) where.push(lte(t.lastMessageAt, q.before));

  if (q.from) {
    const m = schema.messages;
    const pattern = containsPattern(q.from);
    where.push(
      exists(
        sql`(select 1 from ${m} where ${m.threadId} = ${t.id} and (${ilike(m.fromEmail, pattern)} or ${ilike(m.fromName, pattern)}))`,
      ),
    );
  }

  if (q.providerMatches) {
    const matches = q.providerMatches.filter((p) => p.providerThreadIds.length > 0);
    where.push(
      matches.length === 0
        ? sql`false`
        : or(...matches.map((p) => and(eq(t.mailboxId, p.mailboxId), inArray(t.providerThreadId, p.providerThreadIds))))!,
    );
  }

  if (q.cursor) {
    where.push(or(lt(t.lastMessageAt, q.cursor.lastMessageAt), and(eq(t.lastMessageAt, q.cursor.lastMessageAt), lt(t.id, q.cursor.id)))!);
  }
  return where;
}

export class ThreadReader {
  constructor(
    private readonly db: Database,
    private readonly contentKeys: KeyRing,
  ) {}

  private open(table: "threads" | "messages", id: string, column: "subject_enc" | "preview_enc", value: Buffer, keyVersion: number) {
    return decryptField(this.contentKeys, { keyVersion, value }, fieldAad(table, id, column));
  }

  /** Newest first, one page. */
  async list(userId: string, q: ThreadQuery): Promise<{ threads: Thread[]; nextCursor: string | null }> {
    const rows = await this.db
      .select({ t: schema.threads, c: schema.classifications })
      .from(schema.threads)
      .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
      .where(and(...conditions(userId, q)))
      .orderBy(desc(schema.threads.lastMessageAt), desc(schema.threads.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const threads = await this.withMessages(page);
    const last = page[page.length - 1];
    return { threads, nextCursor: rows.length > q.limit && last ? encodeCursor(last.t) : null };
  }

  async byIds(userId: string, ids: string[]): Promise<Thread[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select({ t: schema.threads, c: schema.classifications })
      .from(schema.threads)
      .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
      .where(and(eq(schema.threads.userId, userId), inArray(schema.threads.id, ids)))
      .orderBy(desc(schema.threads.lastMessageAt));
    return this.withMessages(rows);
  }

  /** One thread with its message rows, for the reading pane. */
  async one(userId: string, id: string) {
    const [row] = await this.db
      .select({ t: schema.threads, c: schema.classifications })
      .from(schema.threads)
      .innerJoin(schema.classifications, eq(schema.classifications.threadId, schema.threads.id))
      .where(and(eq(schema.threads.userId, userId), eq(schema.threads.id, id)));
    if (!row) return null;
    const messages = await this.messagesOf([id]);
    return { row, messages };
  }

  messagesOf(threadIds: string[]): Promise<MessageRow[]> {
    return this.db
      .select()
      .from(schema.messages)
      .where(inArray(schema.messages.threadId, threadIds))
      .orderBy(asc(schema.messages.sentAt));
  }

  /** The 200-character preview of a message, shown when its body can't be fetched. */
  messagePreview(m: MessageRow) {
    return this.open("messages", m.id, "preview_enc", m.previewEnc, m.contentKeyVersion);
  }

  /** What a thread links to: its action items (oldest first), its latest follow-up and its meeting. */
  async extrasOf(threadIds: string[]): Promise<Map<string, ThreadExtras>> {
    const byThread = new Map<string, ThreadExtras>(threadIds.map((id) => [id, { actionItems: [] }]));
    if (threadIds.length === 0) return byThread;
    const [items, followUps, meetings] = await Promise.all([
      this.db
        .select()
        .from(schema.actionItems)
        .where(inArray(schema.actionItems.threadId, threadIds))
        .orderBy(asc(schema.actionItems.createdAt), asc(schema.actionItems.id)),
      this.db
        .select({ id: schema.followUps.id, threadId: schema.followUps.threadId })
        .from(schema.followUps)
        .where(inArray(schema.followUps.threadId, threadIds))
        .orderBy(asc(schema.followUps.createdAt)),
      // The last one listed wins: an invitation's own details ("ical") over what the model read ("ai").
      this.db
        .select({ id: schema.meetings.id, threadId: schema.meetings.threadId })
        .from(schema.meetings)
        .where(inArray(schema.meetings.threadId, threadIds))
        .orderBy(asc(schema.meetings.source), asc(schema.meetings.startAt)),
    ]);
    for (const a of items) byThread.get(a.threadId)!.actionItems.push(a);
    for (const f of followUps) byThread.get(f.threadId)!.followUpId = f.id;
    for (const m of meetings) byThread.get(m.threadId)!.meetingId = m.id;
    return byThread;
  }

  private async withMessages(rows: { t: ThreadRow; c: ClassificationRow }[]): Promise<Thread[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.t.id);
    const [messages, extras] = await Promise.all([this.messagesOf(ids), this.extrasOf(ids)]);
    const byThread = new Map<string, MessageRow[]>();
    for (const m of messages) byThread.set(m.threadId, [...(byThread.get(m.threadId) ?? []), m]);
    return rows.map((r) => this.toThread(r.t, r.c, byThread.get(r.t.id) ?? [], undefined, extras.get(r.t.id)));
  }

  /** The web app's Thread. Message bodies are empty unless `bodies` has them (they're never stored). */
  toThread(
    t: ThreadRow,
    c: ClassificationRow,
    messages: MessageRow[],
    bodies?: Map<string, string>,
    extras: ThreadExtras = { actionItems: [] },
  ): Thread {
    const { actionItems } = extras;
    return {
      id: t.id,
      accountId: t.mailboxId,
      subject: this.open("threads", t.id, "subject_enc", t.subjectEnc, t.contentKeyVersion),
      snippet: this.open("threads", t.id, "preview_enc", t.previewEnc, t.contentKeyVersion),
      participants: t.participants,
      messages: messages.map((m): EmailMessage => ({
        id: m.id,
        threadId: t.id,
        from: { name: m.fromName ?? m.fromEmail, email: m.fromEmail },
        to: m.toRecipients,
        cc: m.ccRecipients,
        sentAt: m.sentAt.toISOString(),
        bodyText: bodies?.get(m.id) ?? "",
        attachments: m.attachments.map((a, i) => ({ id: `${m.id}-${i}`, ...a })),
        isFromMe: m.isFromMe,
      })),
      lastMessageAt: t.lastMessageAt.toISOString(),
      unread: t.unread,
      starred: t.starred,
      hasAttachments: t.hasAttachments,
      status: c.status as ActionStatus,
      type: (c.type as EmailType | null) ?? null,
      labelIds: [],
      priority: { level: c.priorityLevel as PriorityLevel, score: c.priorityScore, reasons: c.priorityReasons },
      insights: {
        actionItems: actionItems.map((a) => ({
          id: a.id,
          text: openActionItem(this.contentKeys, a),
          done: a.done,
          ...(a.dueAt ? { dueAt: a.dueAt.toISOString() } : {}),
        })),
        categoryConfidence: c.confidence,
        unsure: c.unsure,
      },
      ...(t.snoozedUntil ? { snoozedUntil: t.snoozedUntil.toISOString() } : {}),
      ...(t.reminderNote ? { reminderNote: t.reminderNote } : {}),
      ...(extras.followUpId ? { followUpId: extras.followUpId } : {}),
      ...(extras.meetingId ? { meetingId: extras.meetingId } : {}),
    };
  }

  /** Sidebar and dashboard counts, with the same rules as the web app's computeCounts. */
  async counts(userId: string, accountIds?: string[]): Promise<Counts> {
    const t = schema.threads;
    const c = schema.classifications;
    const groups = await this.db
      .select({ status: c.status, type: c.type, unread: t.unread, mailboxId: t.mailboxId, n: sql<number>`count(*)::int` })
      .from(t)
      .innerJoin(c, eq(c.threadId, t.id))
      .where(and(eq(t.userId, userId), accountIds?.length ? inArray(t.mailboxId, accountIds) : undefined))
      .groupBy(c.status, c.type, t.unread, t.mailboxId);

    const counts: Counts = {
      total: 0,
      unread: 0,
      byStatus: Object.fromEntries(ACTION_STATUSES.map((s) => [s, 0])) as Counts["byStatus"],
      byType: Object.fromEntries(EMAIL_TYPES.map((s) => [s, 0])) as Counts["byType"],
      byLabel: {},
      byAccount: {},
      vip: 0,
    };
    for (const g of groups) {
      if (g.type === "spam") {
        counts.byType.spam += g.n;
        continue;
      }
      if (g.status in counts.byStatus) counts.byStatus[g.status as ActionStatus] += g.n;
      if (g.status === "done") continue;
      counts.total += g.n;
      if (g.unread) counts.unread += g.n;
      if (g.type && g.type in counts.byType) counts.byType[g.type as EmailType] += g.n;
      counts.byAccount[g.mailboxId] = (counts.byAccount[g.mailboxId] ?? 0) + g.n;
    }
    return counts;
  }
}
