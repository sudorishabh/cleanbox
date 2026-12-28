import { formatFullTime } from "@/lib/dates";
import type { Thread } from "@/lib/types";
import type { ComposerDraft } from "@/stores/ui-store";

const withPrefix = (prefix: string, subject: string) =>
  subject.toLowerCase().startsWith(prefix.toLowerCase()) ? subject : `${prefix} ${subject}`;

/** Reply to whoever wrote last (or to the recipients, if you did). */
export function replyDraft(thread: Thread, body = "", aiDrafted = false): ComposerDraft {
  const last = thread.messages[thread.messages.length - 1];
  const to = last.isFromMe ? last.to.map((p) => p.email) : [last.from.email];
  return {
    mode: "reply",
    threadId: thread.id,
    accountId: thread.accountId,
    to: to.join(", "),
    subject: withPrefix("Re:", thread.subject),
    body,
    aiDrafted,
  };
}

export function forwardDraft(thread: Thread): ComposerDraft {
  const last = thread.messages[thread.messages.length - 1];
  const quoted = `\n\n---------- Forwarded message ----------\nFrom: ${last.from.name} <${last.from.email}>\nDate: ${formatFullTime(last.sentAt)}\nSubject: ${thread.subject}\n\n${last.bodyText}`;
  return {
    mode: "forward",
    threadId: thread.id,
    accountId: thread.accountId,
    to: "",
    subject: withPrefix("Fwd:", thread.subject),
    body: quoted,
  };
}
