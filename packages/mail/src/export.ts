import { schema, type Database } from "@clearbox/db";
import { openActionItem, openMeeting, openReason } from "@clearbox/db/sealed";
import { decryptField, encryptField, fieldAad, type KeyRing } from "@clearbox/shared/crypto";
import { asc, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { gunzipSync, gzipSync } from "node:zlib";
import { openBriefing } from "./assist";

/** Ids only; the export itself never passes through the queue. */
export interface ExportJob {
  userId: string;
  exportId: string;
}

/** A finished export waits this long for its one download. */
export const EXPORT_TTL_SECONDS = 60 * 60;

export const EXPORT_FORMAT = "clearbox-export-1";

export type ExportState = "pending" | "ready" | "failed";

/** The user id is in the key, so deleting the account clears it too. */
export const exportKey = (userId: string, exportId: string) => `cb:export:${userId}:${exportId}`;
const exportAad = (userId: string, exportId: string) => fieldAad("exports", `${userId}:${exportId}`, "file");

type Stored = { state: "pending" | "failed" } | { state: "ready"; v: number; c: string };

/**
 * Everything Clearbox stores about the user, decrypted, as one JSON document. Left out:
 * OAuth tokens, sync cursors, push secrets and sessions, which are Clearbox's means of access
 * rather than the user's data. Email bodies and attachments are never stored, so they stay at
 * the provider.
 */
export async function buildExport(deps: { db: Database; contentKeys: KeyRing }, userId: string) {
  const { db, contentKeys: keys } = deps;
  const open = (table: "threads" | "messages", id: string, column: string, value: Buffer, version: number) =>
    decryptField(keys, { value, keyVersion: version }, fieldAad(table, id, column));

  const [user] = await db
    .select({ id: schema.users.id, email: schema.users.email, name: schema.users.name, timezone: schema.users.timezone, createdAt: schema.users.createdAt })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  if (!user) return null;
  const identities = await db
    .select({ method: schema.authIdentities.method, email: schema.authIdentities.email, emailVerified: schema.authIdentities.emailVerified })
    .from(schema.authIdentities)
    .where(eq(schema.authIdentities.userId, userId));
  const mailboxes = await db
    .select({
      id: schema.mailboxes.id,
      provider: schema.mailboxes.provider,
      email: schema.mailboxes.email,
      displayName: schema.mailboxes.displayName,
      color: schema.mailboxes.color,
      syncState: schema.mailboxes.syncState,
      grantedScopes: schema.mailboxes.grantedScopes,
      connectedAt: schema.mailboxes.connectedAt,
      lastSyncedAt: schema.mailboxes.lastSyncedAt,
    })
    .from(schema.mailboxes)
    .where(eq(schema.mailboxes.userId, userId));

  const threads = (await db.select().from(schema.threads).where(eq(schema.threads.userId, userId)).orderBy(asc(schema.threads.lastMessageAt))).map(
    ({ subjectEnc, previewEnc, contentKeyVersion, userId: _u, ...t }) => ({
      ...t,
      subject: open("threads", t.id, "subject_enc", subjectEnc, contentKeyVersion),
      preview: open("threads", t.id, "preview_enc", previewEnc, contentKeyVersion),
    }),
  );
  const messages = (await db.select().from(schema.messages).where(eq(schema.messages.userId, userId)).orderBy(asc(schema.messages.sentAt))).map(
    ({ subjectEnc, previewEnc, contentKeyVersion, userId: _u, ...m }) => ({
      ...m,
      subject: open("messages", m.id, "subject_enc", subjectEnc, contentKeyVersion),
      preview: open("messages", m.id, "preview_enc", previewEnc, contentKeyVersion),
    }),
  );
  const classifications = (await db.select().from(schema.classifications).where(eq(schema.classifications.userId, userId))).map((row) => {
    const { reasonEnc: _r, contentKeyVersion: _v, userId: _u, ...c } = row;
    return { ...c, reason: openReason(keys, row) };
  });
  const actionItems = (await db.select().from(schema.actionItems).where(eq(schema.actionItems.userId, userId))).map((row) => {
    const { textEnc: _t, contentKeyVersion: _v, userId: _u, ...a } = row;
    return { ...a, text: openActionItem(keys, row) };
  });
  const meetings = (await db.select().from(schema.meetings).where(eq(schema.meetings.userId, userId))).map((row) => {
    const { titleEnc: _t, locationEnc: _l, joinUrlEnc: _j, contentKeyVersion: _v, userId: _u, ...m } = row;
    return { ...m, ...openMeeting(keys, row) };
  });
  const without = <T extends { userId: string }>(rows: T[]) => rows.map(({ userId: _u, ...r }) => r);
  const briefings = (await db.select().from(schema.briefings).where(eq(schema.briefings.userId, userId))).map((b) => ({
    forDate: b.forDate,
    briefing: openBriefing(keys, b),
  }));

  return {
    format: EXPORT_FORMAT,
    exportedAt: new Date().toISOString(),
    user,
    identities,
    mailboxes,
    threads,
    messages,
    classifications,
    actionItems,
    meetings,
    followUps: without(await db.select().from(schema.followUps).where(eq(schema.followUps.userId, userId))),
    notifications: without(await db.select().from(schema.notifications).where(eq(schema.notifications.userId, userId))),
    scheduledSends: without(await db.select().from(schema.scheduledSends).where(eq(schema.scheduledSends.userId, userId))),
    corrections: without(await db.select().from(schema.aiFeedback).where(eq(schema.aiFeedback.userId, userId))),
    aiUsage: without(await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.userId, userId))),
    briefings,
    categories: without(await db.select().from(schema.categories).where(eq(schema.categories.userId, userId))),
    rules: without(await db.select().from(schema.rules).where(eq(schema.rules.userId, userId))),
    settings: (await db.select().from(schema.settings).where(eq(schema.settings.userId, userId)))[0]?.data ?? null,
  };
}

export type UserExport = NonNullable<Awaited<ReturnType<typeof buildExport>>>;

/** Marks an export as started; the worker fills it in. */
export async function startExport(redis: Redis, job: ExportJob) {
  await redis.set(exportKey(job.userId, job.exportId), JSON.stringify({ state: "pending" } satisfies Stored), "EX", EXPORT_TTL_SECONDS);
}

/**
 * Builds the export and keeps it gzipped and encrypted in Redis for one download. An
 * export that has expired, or whose account was deleted, isn't built.
 */
export async function runExportJob(deps: { db: Database; redis: Redis; contentKeys: KeyRing }, job: ExportJob): Promise<"ready" | "skipped"> {
  const key = exportKey(job.userId, job.exportId);
  if (!(await deps.redis.exists(key))) return "skipped";
  const data = await buildExport(deps, job.userId);
  if (!data) return "skipped";
  const sealed = encryptField(deps.contentKeys, gzipSync(JSON.stringify(data)).toString("base64"), exportAad(job.userId, job.exportId));
  const stored: Stored = { state: "ready", v: sealed.keyVersion, c: sealed.value.toString("base64") };
  // XX: only while the pending mark is still there, so a deleted account stays deleted.
  const set = await deps.redis.set(key, JSON.stringify(stored), "EX", EXPORT_TTL_SECONDS, "XX");
  return set ? "ready" : "skipped";
}

/** After the last retry. */
export async function failExportJob(redis: Redis, job: ExportJob) {
  await redis.set(exportKey(job.userId, job.exportId), JSON.stringify({ state: "failed" } satisfies Stored), "EX", EXPORT_TTL_SECONDS, "XX");
}

export async function exportState(redis: Redis, userId: string, exportId: string): Promise<ExportState | null> {
  const raw = await redis.get(exportKey(userId, exportId));
  return raw ? (JSON.parse(raw) as Stored).state : null;
}

/** The finished export as JSON text, once: reading it deletes it. Null when not ready or gone. */
export async function takeExport(deps: { redis: Redis; contentKeys: KeyRing }, userId: string, exportId: string): Promise<string | null> {
  const key = exportKey(userId, exportId);
  const raw = await deps.redis.get(key);
  if (!raw || (JSON.parse(raw) as Stored).state !== "ready") return null;
  const taken = await deps.redis.getdel(key);
  if (!taken) return null;
  const stored = JSON.parse(taken) as Stored & { state: "ready" };
  const b64 = decryptField(deps.contentKeys, { keyVersion: stored.v, value: Buffer.from(stored.c, "base64") }, exportAad(userId, exportId));
  return gunzipSync(Buffer.from(b64, "base64")).toString("utf8");
}
