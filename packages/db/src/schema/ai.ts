import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, id, tstz } from "./columns";
import { rules } from "./config";
import { users } from "./identity";
import { messages, threads, type Person } from "./mail";
import { mailboxes } from "./mailboxes";

const SOURCES = ["rule", "signal", "ai", "user"] as const;

/** The effective categorization of a thread: one row per thread. */
export const classifications = pgTable(
  "classifications",
  {
    threadId: uuid("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** ActionStatus, computed by detectStatus(). */
    status: text("status").notNull(),
    /** EmailType, or null for general conversation. */
    type: text("type"),
    unsure: boolean("unsure").notNull(),
    responseExpectation: text("response_expectation", {
      enum: ["from_me", "from_others", "none"],
    }).notNull(),
    priorityLevel: text("priority_level").notNull(),
    priorityScore: smallint("priority_score").notNull(),
    priorityReasons: text("priority_reasons").array().notNull(),
    confidence: real("confidence").notNull(),
    /** The one-line reason, encrypted with the content key ring; AAD "classifications:<thread_id>:reason_enc". */
    reasonEnc: bytea("reason_enc").notNull(),
    contentKeyVersion: smallint("content_key_version").notNull(),
    source: text("source", { enum: SOURCES }).notNull(),
    ruleId: uuid("rule_id").references(() => rules.id, { onDelete: "set null" }),
    model: text("model"),
    classifiedMessageId: uuid("classified_message_id").references(() => messages.id, {
      onDelete: "set null",
    }),
    userLockedType: boolean("user_locked_type").notNull().default(false),
    /** The user changed the priority: rules and the classifier won't override it. */
    userLockedPriority: boolean("user_locked_priority").notNull().default(false),
    /** A status the user set by hand. It holds until a message newer than status_override_at arrives. */
    statusOverride: text("status_override"),
    statusOverrideAt: tstz("status_override_at"),
    /** When the status changes by itself (a snooze ends, a follow-up falls due); the timer sweep re-checks it then. */
    nextCheckAt: tstz("next_check_at"),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("classifications_source_check", sql`${t.source} in ('rule','signal','ai','user')`),
    check("classifications_priority_score_check", sql`${t.priorityScore} between 0 and 100`),
    index("classifications_user_status_idx").on(t.userId, t.status),
    index("classifications_user_type_idx").on(t.userId, t.type),
    index("classifications_next_check_idx").on(t.nextCheckAt).where(sql`${t.nextCheckAt} is not null`),
  ],
);

export const actionItems = pgTable(
  "action_items",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    /** Encrypted with the content key ring; AAD "action_items:<id>:text_enc". */
    textEnc: bytea("text_enc").notNull(),
    contentKeyVersion: smallint("content_key_version").notNull(),
    dueAt: tstz("due_at"),
    done: boolean("done").notNull().default(false),
    source: text("source", { enum: ["ai", "user"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("action_items_source_check", sql`${t.source} in ('ai','user')`),
    index("action_items_thread_idx").on(t.threadId),
  ],
);

export const meetings = pgTable(
  "meetings",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    mailboxId: uuid("mailbox_id")
      .notNull()
      .references(() => mailboxes.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["meeting", "event", "deadline"] }).notNull(),
    change: text("change", { enum: ["invite", "reschedule", "cancellation", "update"] }).notNull(),
    /** Title, location and join link are encrypted with the content key ring; AAD "meetings:<id>:<column>". */
    titleEnc: bytea("title_enc").notNull(),
    startAt: tstz("start_at").notNull(),
    endAt: tstz("end_at").notNull(),
    allDay: boolean("all_day").notNull(),
    locationEnc: bytea("location_enc"),
    joinUrlEnc: bytea("join_url_enc"),
    contentKeyVersion: smallint("content_key_version").notNull(),
    organizer: jsonb("organizer").$type<Person>().notNull(),
    attendees: jsonb("attendees").$type<Person[]>().notNull(),
    rsvp: text("rsvp").notNull(),
    icalUid: text("ical_uid"),
    providerEventId: text("provider_event_id"),
    addedToCalendar: boolean("added_to_calendar").notNull().default(false),
    previousStartAt: tstz("previous_start_at"),
    source: text("source", { enum: ["ical", "ai"] }).notNull(),
  },
  (t) => [
    check("meetings_source_check", sql`${t.source} in ('ical','ai')`),
    index("meetings_user_start_idx").on(t.userId, t.startAt),
    // An invitation's update or cancellation changes its meeting instead of adding another.
    uniqueIndex("meetings_thread_ical_uid_key").on(t.threadId, t.icalUid).where(sql`${t.icalUid} is not null`),
  ],
);

export const followUps = pgTable(
  "follow_ups",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    state: text("state", { enum: ["pending", "due", "resolved"] }).notNull(),
    dueAt: tstz("due_at").notNull(),
    waitingOn: jsonb("waiting_on").$type<Person>().notNull(),
    createdAt: createdAt(),
    resolvedAt: tstz("resolved_at"),
  },
  (t) => [
    index("follow_ups_user_state_due_idx").on(t.userId, t.state, t.dueAt),
    // At most one open follow-up per thread.
    uniqueIndex("follow_ups_thread_open_key").on(t.threadId).where(sql`${t.state} <> 'resolved'`),
  ],
);

/**
 * A user's correction of a category (§9, decision 4). Used only in that user's prompts.
 * Holds no subject or preview: those are read from messages while the message exists.
 */
export const aiFeedback = pgTable(
  "ai_feedback",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mailboxId: uuid("mailbox_id")
      .notNull()
      .references(() => mailboxes.id, { onDelete: "cascade" }),
    /** SET NULL keeps the domain-only example after the message is deleted. */
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
    senderDomain: text("sender_domain").notNull(),
    field: text("field", { enum: ["status", "type"] }).notNull(),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    createdAt: createdAt(),
  },
  (t) => [index("ai_feedback_user_created_idx").on(t.userId, t.createdAt.desc())],
);

export const aiUsage = pgTable(
  "ai_usage",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    feature: text("feature", {
      enum: ["classify", "summary", "smart_replies", "draft", "rewrite", "search", "briefing", "nudge"],
    }).notNull(),
    model: text("model").notNull(),
    requests: integer("requests").notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    cachedTokens: bigint("cached_tokens", { mode: "number" }).notNull().default(0),
    /** Includes reasoning tokens. */
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" }).notNull().default(0),
    latencyMsTotal: bigint("latency_ms_total", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    primaryKey({ name: "ai_usage_pkey", columns: [t.userId, t.day, t.feature, t.model] }),
  ],
);

export const briefings = pgTable(
  "briefings",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    forDate: date("for_date", { mode: "string" }).notNull(),
    /** DailyBriefing. Only the last 7 days are kept. */
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    generatedAt: tstz("generated_at").notNull(),
  },
  (t) => [primaryKey({ name: "briefings_pkey", columns: [t.userId, t.forDate] })],
);
