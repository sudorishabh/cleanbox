import { boolean, index, integer, jsonb, pgTable, smallint, text, unique, uuid } from "drizzle-orm/pg-core";
import { bytea, citext, id, tstz } from "./columns";
import { users } from "./identity";
import { mailboxes } from "./mailboxes";

export interface Person {
  name: string;
  email: string;
}

export interface AttachmentMeta {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export const threads = pgTable(
  "threads",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mailboxId: uuid("mailbox_id")
      .notNull()
      .references(() => mailboxes.id, { onDelete: "cascade" }),
    providerThreadId: text("provider_thread_id").notNull(),
    /** Encrypted with the content key ring; AAD "threads:<id>:subject_enc". */
    subjectEnc: bytea("subject_enc").notNull(),
    /** Encrypted, at most 200 characters before encryption. */
    previewEnc: bytea("preview_enc").notNull(),
    contentKeyVersion: smallint("content_key_version").notNull(),
    participants: jsonb("participants").$type<Person[]>().notNull(),
    lastMessageAt: tstz("last_message_at").notNull(),
    lastMessageFromMe: boolean("last_message_from_me").notNull(),
    messageCount: integer("message_count").notNull(),
    unread: boolean("unread").notNull(),
    starred: boolean("starred").notNull(),
    hasAttachments: boolean("has_attachments").notNull(),
    /** false means archived at the provider, which the app shows as Done. */
    inInbox: boolean("in_inbox").notNull(),
    providerSpam: boolean("provider_spam").notNull().default(false),
    snoozedUntil: tstz("snoozed_until"),
    reminderNote: text("reminder_note"),
    doneAt: tstz("done_at"),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("threads_mailbox_provider_thread_key").on(t.mailboxId, t.providerThreadId),
    index("threads_user_last_message_idx").on(t.userId, t.lastMessageAt.desc()),
    index("threads_mailbox_in_inbox_idx").on(t.mailboxId, t.inInbox),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    /** RFC 5322 Message-ID, for threading replies. */
    internetMessageId: text("internet_message_id"),
    subjectEnc: bytea("subject_enc").notNull(),
    previewEnc: bytea("preview_enc").notNull(),
    contentKeyVersion: smallint("content_key_version").notNull(),
    fromName: text("from_name"),
    fromEmail: citext("from_email").notNull(),
    toRecipients: jsonb("to_recipients").$type<Person[]>().notNull(),
    ccRecipients: jsonb("cc_recipients").$type<Person[]>().notNull().default([]),
    sentAt: tstz("sent_at").notNull(),
    isFromMe: boolean("is_from_me").notNull(),
    /** Metadata only. Attachments are never downloaded or stored. */
    attachments: jsonb("attachments").$type<AttachmentMeta[]>().notNull().default([]),
    listUnsubscribe: text("list_unsubscribe"),
    hasCalendarPart: boolean("has_calendar_part").notNull().default(false),
    providerLabels: text("provider_labels").array().notNull().default([]),
  },
  (t) => [
    unique("messages_thread_provider_message_key").on(t.threadId, t.providerMessageId),
    index("messages_thread_sent_idx").on(t.threadId, t.sentAt),
  ],
);
