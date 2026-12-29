/**
 * What the classifier sees of a thread (design §5, "What is sent to the model"): headers,
 * the last message's own text with quotes and signature removed, and a short excerpt of
 * the message before it. Attachments and whole threads are never sent.
 */

export interface PersonRef {
  name?: string | null;
  email: string;
}

export interface ClassifyMessage {
  from: PersonRef;
  to: PersonRef[];
  cc: PersonRef[];
  sentAt: Date;
  fromMe: boolean;
  /** Plain text of the body. HTML is converted before it gets here. */
  text: string;
  listUnsubscribe: boolean;
  hasCalendarPart: boolean;
}

export interface ClassifyThreadInput {
  subject: string;
  /** Oldest first; only the last two are used. */
  messages: ClassifyMessage[];
}

export interface UserContext {
  name: string;
  /** Every connected mailbox address, so "to me" is recognized across accounts. */
  addresses: string[];
  timeZone: string;
  today: Date;
  vipSenders: string[];
}

/** A past correction (§9, decision 4). Subject and preview are absent once the message is gone. */
export interface CorrectionExample {
  senderDomain: string;
  subject?: string | null;
  preview?: string | null;
  field: "type" | "status";
  from: string | null;
  to: string | null;
}

/** About 1,500 tokens of English. */
export const LAST_MESSAGE_MAX_CHARS = 6_000;
export const PREVIOUS_EXCERPT_CHARS = 300;
export const MAX_CORRECTIONS = 20;

/** Escapes text so nothing in an email can close or forge a tag in the prompt. */
export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const QUOTE_HEADERS = [
  /^On .{1,200}wrote:\s*$/m, // Gmail, Apple Mail
  /^Le .{1,200}a écrit\s*:\s*$/m,
  /^Am .{1,200}schrieb .{0,100}:\s*$/m,
  /^-{2,}\s*Original Message\s*-{2,}\s*$/im, // Outlook
  /^-{2,}\s*Forwarded message\s*-{2,}\s*$/im,
  /^_{10,}\s*$/m, // Outlook's rule above the quoted header
  /^From: .+\r?\n(?:.+\r?\n){0,3}?(?:Sent|Date): .+$/m, // Outlook header block
];
const SIGNATURE_MARKERS = [
  /^-- ?$/m, // the standard delimiter
  /^Sent from my (?:iPhone|iPad|Android|mobile device|Galaxy).*$/im,
  /^Get Outlook for (?:iOS|Android).*$/im,
];

/**
 * The text this message adds: everything above the first quoted-reply marker or
 * signature, without ">" lines, with runs of blank lines folded.
 */
export function ownText(text: string): string {
  let body = text.replace(/\r\n/g, "\n");
  for (const marker of [...QUOTE_HEADERS, ...SIGNATURE_MARKERS]) {
    const match = marker.exec(body);
    // Keep a marker on the very first line: a message that is only a forward still says something.
    if (match && match.index > 0) body = body.slice(0, match.index);
  }
  return body
    .split("\n")
    .filter((line) => !line.startsWith(">"))
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Cuts at a word boundary near `max` and marks the cut. */
export function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${space > max * 0.8 ? cut.slice(0, space) : cut}…`;
}

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();
/** "Name <address>", or the address alone. */
export const formatPerson = (p: PersonRef) => (p.name && p.name !== p.email ? `${p.name} <${p.email}>` : p.email);

/** The calendar day in `timeZone`, as YYYY-MM-DD. */
export function dateIn(timeZone: string, d: Date): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** The second user message: who the user is, then their corrections. Changes only on a new correction (or day). */
export function buildUserContext(user: UserContext, corrections: CorrectionExample[]): string {
  const lines = [
    "<user_context>",
    `Name: ${escapeXml(user.name)}`,
    `Addresses: ${user.addresses.map(escapeXml).join(", ")}`,
    `Time zone: ${escapeXml(user.timeZone)}`,
    `Today: ${dateIn(user.timeZone, user.today)}`,
    `VIP senders: ${user.vipSenders.length ? user.vipSenders.map(escapeXml).join(", ") : "none"}`,
    "</user_context>",
  ];
  const recent = corrections.slice(0, MAX_CORRECTIONS);
  if (recent.length > 0) {
    lines.push("<corrections>");
    for (const c of recent) {
      const attrs = [`sender_domain="${escapeXml(c.senderDomain)}"`];
      if (c.subject) attrs.push(`subject="${escapeXml(cap(c.subject, 120))}"`);
      if (c.preview) attrs.push(`preview="${escapeXml(cap(c.preview, 160))}"`);
      lines.push(`<example ${attrs.join(" ")}>`);
      lines.push(`  ${c.field}: ${c.from ?? "none"} → ${c.to ?? "none"}`);
      lines.push("</example>");
    }
    lines.push("</corrections>");
  }
  return lines.join("\n");
}

/** The last user message: the email itself. */
export function buildEmailBlock(thread: ClassifyThreadInput, userAddresses: string[]): string {
  const last = thread.messages[thread.messages.length - 1];
  if (!last) throw new Error("A thread to classify needs at least one message");
  const previous = thread.messages.length > 1 ? thread.messages[thread.messages.length - 2] : undefined;
  const mine = new Set(userAddresses.map((a) => a.toLowerCase()));
  const userIs = last.to.some((p) => mine.has(p.email.toLowerCase()))
    ? "to"
    : last.cc.some((p) => mine.has(p.email.toLowerCase()))
      ? "cc"
      : last.fromMe
        ? "sender"
        : "bcc_or_list";

  const meta = [
    `from="${escapeXml(last.fromMe ? `me (${formatPerson(last.from)})` : formatPerson(last.from))}"`,
    `user_is="${userIs}"`,
    `recipients="${last.to.length + last.cc.length}"`,
    `date="${last.sentAt.toISOString()}"`,
    `list="${last.listUnsubscribe ? "yes" : "no"}"`,
    `has_calendar="${last.hasCalendarPart ? "yes" : "no"}"`,
  ];
  const lines = ["<email>", `<meta ${meta.join(" ")} />`, `<subject>${escapeXml(cap(thread.subject, 300))}</subject>`];
  if (previous) {
    const excerpt = cap(ownText(previous.text), PREVIOUS_EXCERPT_CHARS);
    const from = previous.fromMe ? "me" : escapeXml(formatPerson(previous.from));
    lines.push(`<previous_message from="${from}" excerpt="${escapeXml(excerpt)}" />`);
  }
  lines.push(`<last_message>${escapeXml(cap(ownText(last.text), LAST_MESSAGE_MAX_CHARS))}</last_message>`);
  lines.push("</email>");
  return lines.join("\n");
}

export { domainOf };
