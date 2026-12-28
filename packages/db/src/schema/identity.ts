import { sql } from "drizzle-orm";
import { check, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { bytea, citext, createdAt, id, tstz } from "./columns";

export const users = pgTable("users", {
  id: id(),
  email: citext("email").notNull().unique(),
  name: text("name"),
  timezone: text("timezone").notNull().default("UTC"),
  createdAt: createdAt(),
});

/** How a user signs in. Holds no provider tokens: sign-in needs none. */
export const authIdentities = pgTable(
  "auth_identities",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    method: text("method", { enum: ["google", "microsoft"] }).notNull(),
    /** Provider "sub" (Google) or "tid:oid" (Microsoft). */
    subject: text("subject").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("auth_identities_method_subject_key").on(t.method, t.subject),
    check("auth_identities_method_check", sql`${t.method} in ('google','microsoft')`),
    index("auth_identities_user_idx").on(t.userId),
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
