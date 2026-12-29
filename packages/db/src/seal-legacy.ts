import type { KeyRing } from "@clearbox/shared/crypto";
import postgres from "postgres";
import { sealActionItem, sealMeeting, sealReason } from "./sealed";

const BATCH = 500;

/** True while the plain columns that migration 0006 drops are still there. */
export async function hasLegacyContent(url: string): Promise<boolean> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const [row] = await sql<{ n: number }[]>`
      select count(*)::int as n from information_schema.columns
      where table_schema = 'public' and table_name = 'classifications' and column_name = 'reason'`;
    return row!.n > 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * Encrypts the reason, action item and meeting text stored in plain columns before
 * Milestone 8, so migration 0006 can drop those columns. Adds the encrypted columns
 * first (0005 does the same, if needed). Rows already sealed are skipped, so it can be re-run.
 */
export async function sealLegacyContent(url: string, keys: KeyRing): Promise<{ reasons: number; actionItems: number; meetings: number }> {
  const counts = { reasons: 0, actionItems: 0, meetings: 0 };
  if (!(await hasLegacyContent(url))) return counts;
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe(`
        ALTER TABLE "action_items" ADD COLUMN IF NOT EXISTS "text_enc" bytea, ADD COLUMN IF NOT EXISTS "content_key_version" smallint;
        ALTER TABLE "classifications" ADD COLUMN IF NOT EXISTS "reason_enc" bytea, ADD COLUMN IF NOT EXISTS "content_key_version" smallint;
        ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "title_enc" bytea, ADD COLUMN IF NOT EXISTS "location_enc" bytea,
          ADD COLUMN IF NOT EXISTS "join_url_enc" bytea, ADD COLUMN IF NOT EXISTS "content_key_version" smallint;
      `);

      for (;;) {
        const rows = await tx<{ thread_id: string; reason: string }[]>`
          select thread_id, reason from classifications where reason_enc is null limit ${BATCH}`;
        for (const r of rows) {
          const s = sealReason(keys, r.thread_id, r.reason);
          await tx`update classifications set reason_enc = ${s.reasonEnc}, content_key_version = ${s.contentKeyVersion} where thread_id = ${r.thread_id}`;
        }
        counts.reasons += rows.length;
        if (rows.length < BATCH) break;
      }

      for (;;) {
        const rows = await tx<{ id: string; text: string }[]>`select id, text from action_items where text_enc is null limit ${BATCH}`;
        for (const r of rows) {
          const s = sealActionItem(keys, r.id, r.text);
          await tx`update action_items set text_enc = ${s.textEnc}, content_key_version = ${s.contentKeyVersion} where id = ${r.id}`;
        }
        counts.actionItems += rows.length;
        if (rows.length < BATCH) break;
      }

      for (;;) {
        const rows = await tx<{ id: string; title: string; location: string | null; join_url: string | null }[]>`
          select id, title, location, join_url from meetings where title_enc is null limit ${BATCH}`;
        for (const r of rows) {
          const s = sealMeeting(keys, r.id, { title: r.title, location: r.location, joinUrl: r.join_url });
          await tx`update meetings set title_enc = ${s.titleEnc}, location_enc = ${s.locationEnc}, join_url_enc = ${s.joinUrlEnc},
            content_key_version = ${s.contentKeyVersion} where id = ${r.id}`;
        }
        counts.meetings += rows.length;
        if (rows.length < BATCH) break;
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
  return counts;
}
