import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, smallint, text, unique, uuid } from "drizzle-orm/pg-core";
import { bytea, citext, id, tstz } from "./columns";
import { users } from "./identity";

export const mailboxes = pgTable(
  "mailboxes",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["gmail", "outlook"] }).notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    email: citext("email").notNull(),
    displayName: text("display_name").notNull(),
    color: text("color").notNull(),
    syncState: text("sync_state", { enum: ["synced", "syncing", "error", "disconnected"] }).notNull(),
    /** User-safe message. Never a provider payload. */
    syncError: text("sync_error"),
    syncProgress: jsonb("sync_progress").$type<{ percent: number; label: string }>(),
    lastSyncedAt: tstz("last_synced_at"),
    connectedAt: tstz("connected_at").notNull().defaultNow(),
    grantedScopes: text("granted_scopes").array().notNull(),

    // OAuth tokens, AES-256-GCM, mailbox id as AAD (packages/shared/crypto).
    tokenCiphertext: bytea("token_ciphertext").notNull(),
    tokenIv: bytea("token_iv").notNull(),
    tokenKeyVersion: smallint("token_key_version").notNull(),
    tokenExpiresAt: tstz("token_expires_at").notNull(),

    historyCursor: text("history_cursor"),
    watchId: text("watch_id"),
    watchSecretHash: bytea("watch_secret_hash"),
    watchExpiresAt: tstz("watch_expires_at"),
  },
  (t) => [
    unique("mailboxes_user_provider_account_key").on(t.userId, t.provider, t.providerAccountId),
    check("mailboxes_provider_check", sql`${t.provider} in ('gmail','outlook')`),
    check(
      "mailboxes_sync_state_check",
      sql`${t.syncState} in ('synced','syncing','error','disconnected')`,
    ),
    index("mailboxes_watch_expires_idx").on(t.watchExpiresAt),
  ],
);
