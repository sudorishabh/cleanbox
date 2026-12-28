import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea, citext, createdAt, id, tstz } from "./columns";

export const users = pgTable(
  "users",
  {
    id: id(),
    /** Not unique on its own: an unverified sign-in can't reserve an address someone else owns. */
    email: citext("email").notNull(),
    /** True only when the account was created from an identity whose provider verified the address. */
    emailVerified: boolean("email_verified").notNull().default(false),
    name: text("name"),
    timezone: text("timezone").notNull().default("UTC"),
    createdAt: createdAt(),
  },
  (t) => [
    // At most one account owns a verified address; only that one can be joined automatically.
    uniqueIndex("users_verified_email_key").on(t.email).where(sql`${t.emailVerified}`),
    index("users_email_idx").on(t.email),
  ],
);

/** How a user signs in. Holds no provider tokens: sign-in needs none. */
export const authIdentities = pgTable(
  "auth_identities",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    method: text("method", { enum: ["google", "microsoft"] }).notNull(),
    /** Provider "sub" (Google) or "tid:oid" (Microsoft). Identities are keyed by this, never by email. */
    subject: text("subject").notNull(),
    /** The address the provider reported at the last sign-in. */
    email: citext("email").notNull(),
    /** Whether the provider vouched for that address. Always false for Microsoft. */
    emailVerified: boolean("email_verified").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("auth_identities_method_subject_key").on(t.method, t.subject),
    // One Google and one Microsoft sign-in per account keeps Settings unambiguous.
    unique("auth_identities_user_method_key").on(t.userId, t.method),
    check("auth_identities_method_check", sql`${t.method} in ('google','microsoft')`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    /** Keyed hash of the cookie value. The raw value is never stored. */
    idHash: bytea("id_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    csrfSecret: bytea("csrf_secret").notNull(),
    createdAt: createdAt(),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
    /** Sliding 30 days, capped at 90 days from created_at. */
    expiresAt: tstz("expires_at").notNull(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);
