import { parseKeyRing } from "@clearbox/shared/crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "./client";
import { migrationsFolder, runMigrations } from "./migrate";
import * as s from "./schema/index";
import { hasLegacyContent, sealLegacyContent } from "./seal-legacy";
import { openActionItem, openMeeting, openReason } from "./sealed";
import { resetTestDatabase } from "./testing";

const url = process.env.TEST_DATABASE_URL;

/** The migrations up to and including `lastTag`, as a database before Milestone 8 had them. */
function migrationsUpTo(lastTag: string) {
  const dir = mkdtempSync(join(tmpdir(), "clearbox-migrations-"));
  cpSync(migrationsFolder, dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((e) => e.tag === lastTag);
  journal.entries = journal.entries.slice(0, last + 1);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

describe.skipIf(!url)("encrypting text stored before Milestone 8 (integration)", () => {
  const keys = parseKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("encrypts existing rows, then drops the plain columns, keeping every value", async () => {
    await resetTestDatabase(url!);
    // Back to the schema of Milestone 7: drop everything and apply migrations up to 0004 only.
    const raw = postgres(url!, { max: 1, onnotice: () => {} });
    await raw.unsafe("DROP SCHEMA public CASCADE; DROP SCHEMA drizzle CASCADE; CREATE SCHEMA public;");
    const dir = migrationsUpTo("0004_timers_and_invitations");
    dirs.push(dir);
    await migrate(drizzle(raw), { migrationsFolder: dir });

    const enc = Buffer.from("ciphertext");
    const [user] = await raw`insert into users (id, email, email_verified) values (gen_random_uuid(), 'alex@example.com', true) returning id`;
    const [mailbox] = await raw`
      insert into mailboxes (id, user_id, provider, provider_account_id, email, display_name, color, sync_state, granted_scopes,
        token_ciphertext, token_iv, token_key_version, token_expires_at)
      values (gen_random_uuid(), ${user!.id}, 'gmail', 'g-1', 'alex@example.com', 'Work', 'blue', 'synced', '{}', ${enc}, ${enc}, 1, now())
      returning id`;
    const [thread] = await raw`
      insert into threads (id, user_id, mailbox_id, provider_thread_id, subject_enc, preview_enc, content_key_version, participants,
        last_message_at, last_message_from_me, message_count, unread, starred, has_attachments, in_inbox)
      values (gen_random_uuid(), ${user!.id}, ${mailbox!.id}, 't-1', ${enc}, ${enc}, 1, '[]', now(), false, 1, true, false, false, true)
      returning id`;
    await raw`
      insert into classifications (thread_id, user_id, status, unsure, response_expectation, priority_level, priority_score,
        priority_reasons, confidence, reason, source)
      values (${thread!.id}, ${user!.id}, 'needs_reply', false, 'from_me', 'high', 80, '{}', 0.9, 'Priya asked for the Q3 numbers.', 'ai')`;
    const [item] = await raw`
      insert into action_items (id, user_id, thread_id, text, source)
      values (gen_random_uuid(), ${user!.id}, ${thread!.id}, 'Send the Q3 numbers', 'ai') returning id`;
    const [meeting] = await raw`
      insert into meetings (id, user_id, thread_id, mailbox_id, kind, change, title, start_at, end_at, all_day, location, join_url,
        organizer, attendees, rsvp, source)
      values (gen_random_uuid(), ${user!.id}, ${thread!.id}, ${mailbox!.id}, 'meeting', 'invite', 'Q3 review', now(), now(), false,
        'Room 4', null, '{"name":"Priya","email":"priya@acme.com"}', '[]', 'needs_action', 'ai')
      returning id`;

    // Migrating without encrypting first changes nothing.
    await expect(runMigrations(url!)).rejects.toThrow();
    expect(await hasLegacyContent(url!)).toBe(true);

    expect(await sealLegacyContent(url!, keys)).toEqual({ reasons: 1, actionItems: 1, meetings: 1 });
    expect(await sealLegacyContent(url!, keys)).toEqual({ reasons: 0, actionItems: 0, meetings: 0 });
    await runMigrations(url!);
    expect(await hasLegacyContent(url!)).toBe(false);
    await raw.end({ timeout: 5 });

    const { db, close } = createDb(url!, { max: 1 });
    try {
      const [c] = await db.select().from(s.classifications);
      expect(openReason(keys, c!)).toBe("Priya asked for the Q3 numbers.");
      const [a] = await db.select().from(s.actionItems);
      expect(a!.id).toBe(item!.id);
      expect(openActionItem(keys, a!)).toBe("Send the Q3 numbers");
      const [m] = await db.select().from(s.meetings);
      expect(m!.id).toBe(meeting!.id);
      expect(openMeeting(keys, m!)).toEqual({ title: "Q3 review", location: "Room 4", joinUrl: null });
    } finally {
      await close();
    }
  });
});
