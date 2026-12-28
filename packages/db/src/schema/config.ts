import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, id, tstz } from "./columns";
import { users } from "./identity";
import { threads } from "./mail";
import { mailboxes } from "./mailboxes";

/** Overrides for system statuses and types, plus custom labels. */
export const categories = pgTable(
  "categories",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["status", "type", "label"] }).notNull(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    color: text("color").notNull(),
    icon: text("icon").notNull(),
    system: boolean("system").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [unique("categories_user_kind_key_key").on(t.userId, t.kind, t.key)],
);

export const threadLabels = pgTable(
  "thread_labels",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ name: "thread_labels_pkey", columns: [t.threadId, t.categoryId] })],
);

export interface RuleAction {
  setType?: string;
  setStatus?: string;
  addLabelId?: string;
  setPriority?: string;
}

export const rules = pgTable(
  "rules",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull(),
    position: integer("position").notNull(),
    whenField: text("when_field", { enum: ["from", "domain", "subject"] }).notNull(),
    whenOp: text("when_op", { enum: ["contains", "equals"] }).notNull(),
    whenValue: text("when_value").notNull(),
    action: jsonb("action").$type<RuleAction>().notNull(),
  },
  (t) => [index("rules_user_idx").on(t.userId, t.position)],
);

export const settings = pgTable("settings", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** The Phase 1 Settings shape plus mirrorCategoriesToProvider and initialSyncDays. */
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  updatedAt: tstz("updated_at").notNull().defaultNow(),
});

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: [
        "follow_up_due",
        "snooze_wake",
        "meeting_change",
        "needs_reply",
        "send_later_failed",
        "send_later_draft_missing",
      ],
    }).notNull(),
    threadId: uuid("thread_id").references(() => threads.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    readAt: tstz("read_at"),
  },
  (t) => [index("notifications_user_created_idx").on(t.userId, t.createdAt.desc())],
);

/** "Send later": the message itself lives only as a draft at the provider. */
export const scheduledSends = pgTable(
  "scheduled_sends",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mailboxId: uuid("mailbox_id")
      .notNull()
      .references(() => mailboxes.id, { onDelete: "cascade" }),
    /** Gmail draft id, or Graph immutable message id. */
    providerDraftId: text("provider_draft_id").notNull(),
    sendAt: tstz("send_at").notNull(),
    threadId: uuid("thread_id").references(() => threads.id, { onDelete: "set null" }),
    remindAfterDays: smallint("remind_after_days"),
    state: text("state", { enum: ["scheduled", "sending", "sent", "canceled", "failed"] }).notNull(),
    attempts: smallint("attempts").notNull().default(0),
    /** A ProviderError code. Never a provider payload. */
    lastErrorCode: text("last_error_code"),
  },
  (t) => [
    check(
      "scheduled_sends_state_check",
      sql`${t.state} in ('scheduled','sending','sent','canceled','failed')`,
    ),
    index("scheduled_sends_due_idx").on(t.state, t.sendAt),
  ],
);

/** Survives account deletion and holds no content. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    /** HMAC of the user id (AUDIT_HMAC_KEY): linkable, not identifying. */
    userRef: bytea("user_ref").notNull(),
    action: text("action", {
      enum: ["user.signup", "identity.link", "mailbox.connect", "mailbox.disconnect", "data.export", "user.delete"],
    }).notNull(),
    mailboxProvider: text("mailbox_provider"),
    createdAt: createdAt(),
    requestId: text("request_id"),
  },
  (t) => [index("audit_log_user_ref_idx").on(t.userRef)],
);
