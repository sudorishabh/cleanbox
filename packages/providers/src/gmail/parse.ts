import { convert } from "html-to-text";
import type { Address, ProviderMessageMeta } from "../types";

/** The subset of Gmail's MessagePart that Clearbox reads. */
export interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

const header = (part: GmailPart | undefined, name: string) =>
  part?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value?.trim() || undefined;

/** Splits an address list on commas outside quotes and angle brackets. */
function splitAddresses(value: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let angle = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === "\\" && quoted) {
      current += c + (value[++i] ?? "");
      continue;
    }
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "<") angle++;
    else if (!quoted && c === ">") angle = Math.max(0, angle - 1);
    if (c === "," && !quoted && angle === 0) {
      out.push(current);
      current = "";
    } else current += c;
  }
  out.push(current);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** "Name <a@b.c>", "\"Last, First\" <a@b.c>" or "a@b.c" into addresses; anything without an @ is dropped. */
export function parseAddressList(value: string | undefined): Address[] {
  if (!value) return [];
  const result: Address[] = [];
  for (const item of splitAddresses(value)) {
    const angled = /^(.*)<([^<>]+)>\s*$/.exec(item);
    const email = (angled ? angled[2]! : item).trim().replace(/^mailto:/i, "");
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) continue;
    const name = angled
      ? angled[1]!.trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1").trim()
      : "";
    result.push(name ? { name, email: email.toLowerCase() } : { email: email.toLowerCase() });
  }
  return result;
}

/** Gmail snippets are HTML-escaped. */
export function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return named[code.toLowerCase()] ?? match;
  });
}

function* walk(part: GmailPart | undefined): Generator<GmailPart> {
  if (!part) return;
  yield part;
  for (const child of part.parts ?? []) yield* walk(child);
}

const isCalendar = (p: GmailPart) =>
  p.mimeType?.toLowerCase() === "text/calendar" || /\.ics$/i.test(p.filename ?? "");

function attachmentsOf(payload: GmailPart | undefined): ProviderMessageMeta["attachments"] {
  const out: ProviderMessageMeta["attachments"] = [];
  for (const p of walk(payload)) {
    if (!p.filename) continue;
    const disposition = header(p, "Content-Disposition")?.toLowerCase() ?? "";
    // Inline images in signatures aren't attachments the person cares about.
    if (disposition.startsWith("inline") && header(p, "Content-ID")) continue;
    out.push({ filename: p.filename, mimeType: p.mimeType ?? "application/octet-stream", sizeBytes: p.body?.size ?? 0 });
  }
  return out;
}

function listUnsubscribe(payload: GmailPart | undefined): ProviderMessageMeta["listUnsubscribe"] {
  const value = header(payload, "List-Unsubscribe");
  if (!value) return undefined;
  const targets = [...value.matchAll(/<([^>]+)>/g)].map((m) => m[1]!.trim());
  const url = targets.find((t) => /^https:\/\//i.test(t));
  const mailto = targets.find((t) => /^mailto:/i.test(t));
  if (!url && !mailto) return undefined;
  const oneClick = /List-Unsubscribe=One-Click/i.test(header(payload, "List-Unsubscribe-Post") ?? "");
  return { url, mailto, oneClick: oneClick && Boolean(url) };
}

function isAutomated(payload: GmailPart | undefined): boolean {
  const autoSubmitted = header(payload, "Auto-Submitted")?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  const precedence = header(payload, "Precedence")?.toLowerCase();
  if (precedence && ["bulk", "list", "junk", "auto_reply"].includes(precedence)) return true;
  return Boolean(header(payload, "X-Autoreply") || header(payload, "X-Autorespond"));
}

const CATEGORY_HINTS: Record<string, NonNullable<ProviderMessageMeta["providerCategoryHint"]>> = {
  CATEGORY_PROMOTIONS: "promotions",
  CATEGORY_SOCIAL: "social",
  CATEGORY_UPDATES: "updates",
  CATEGORY_FORUMS: "forums",
  CATEGORY_PERSONAL: "focused",
};

const stripAngles = (id: string | undefined) => id?.replace(/^<|>$/g, "") || undefined;

/** Turns a Gmail message (metadata and part structure, no body data) into ProviderMessageMeta. */
export function toMessageMeta(message: GmailMessage): ProviderMessageMeta {
  const labels = message.labelIds ?? [];
  const payload = message.payload;
  const from = parseAddressList(header(payload, "From"))[0] ?? { email: "unknown@invalid" };
  const hint = labels.map((l) => CATEGORY_HINTS[l]).find(Boolean);
  return {
    providerMessageId: message.id,
    providerThreadId: message.threadId,
    internetMessageId: stripAngles(header(payload, "Message-ID")),
    inReplyTo: stripAngles(header(payload, "In-Reply-To")),
    subject: header(payload, "Subject") ?? "",
    snippet: decodeEntities(message.snippet ?? "").trim(),
    from,
    to: parseAddressList(header(payload, "To")),
    cc: parseAddressList(header(payload, "Cc")),
    sentAt: new Date(Number(message.internalDate ?? 0)),
    sentByUser: labels.includes("SENT"),
    labels,
    inInbox: labels.includes("INBOX"),
    isSpam: labels.includes("SPAM"),
    isRead: !labels.includes("UNREAD"),
    isStarred: labels.includes("STARRED"),
    attachments: attachmentsOf(payload),
    listUnsubscribe: listUnsubscribe(payload),
    listId: header(payload, "List-Id"),
    automated: isAutomated(payload),
    hasCalendarPart: [...walk(payload)].some(isCalendar),
    providerCategoryHint: hint ?? (labels.length ? "other" : undefined),
  };
}

const decodeBase64Url = (data: string) => Buffer.from(data, "base64url").toString("utf8");

/**
 * HTML to plain text. Links keep their address in brackets; images and scripts are dropped.
 * Email HTML is attacker-controlled, so depth, width and length are capped: past the caps
 * text is cut short instead of exhausting the stack or memory.
 */
export function htmlToText(html: string): string {
  return convert(html, {
    wordwrap: false,
    limits: { maxDepth: 64, maxChildNodes: 2000, maxInputLength: 2_000_000, ellipsis: " …" },
    selectors: [
      { selector: "img", format: "skip" },
      { selector: "style", format: "skip" },
      { selector: "script", format: "skip" },
      { selector: "a", options: { hideLinkHrefIfSameAsText: true, ignoreHref: false } },
    ],
  }).trim();
}

/** The readable text of a full Gmail message: text/plain if present, else converted HTML. */
export function extractBody(payload: GmailPart | undefined): { text: string; calendarIcs?: string } {
  const parts = [...walk(payload)].filter((p) => !p.filename || isCalendar(p));
  const plain = parts.find((p) => p.mimeType?.toLowerCase() === "text/plain" && p.body?.data);
  const html = parts.find((p) => p.mimeType?.toLowerCase() === "text/html" && p.body?.data);
  const calendar = parts.find((p) => isCalendar(p) && p.body?.data);
  const text = plain ? decodeBase64Url(plain.body!.data!).replace(/\r\n/g, "\n").trim() : html ? htmlToText(decodeBase64Url(html.body!.data!)) : "";
  return { text, calendarIcs: calendar ? decodeBase64Url(calendar.body!.data!) : undefined };
}
