import { ProviderError, type Address, type OutgoingMime } from "./types";

/** A deliberately plain address check: one @, no spaces, no angle brackets, no line breaks. */
const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

/** Header values never carry a line break: a stray CR or LF would start a header of the sender's choosing. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

/** RFC 2047 encoded word for non-ASCII header text, split so each line stays short. */
export function encodeHeaderText(value: string): string {
  const text = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let chunk = "";
  for (const ch of text) {
    // 45 bytes of UTF-8 become 60 base64 characters, inside the 75-character limit.
    if (Buffer.byteLength(chunk + ch) > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join(" ");
}

function formatAddress(a: Address | string): string {
  const email = oneLine(typeof a === "string" ? a : a.email);
  if (!ADDRESS.test(email)) throw new ProviderError("invalid-request", "mime: invalid address");
  const name = typeof a === "string" ? undefined : a.name && oneLine(a.name);
  if (!name) return email;
  const display = /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, "\\$&")}"` : encodeHeaderText(name);
  return `${display} <${email}>`;
}

/** Only message ids from the thread go into In-Reply-To and References: "<id@host>" with nothing else. */
const MESSAGE_ID = /^<[^\s<>]+>$/;

/** Base64 body wrapped at 76 characters, so UTF-8 survives every relay unchanged. */
const wrappedBase64 = (text: string) => (Buffer.from(text, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");

/**
 * Builds a plain-text RFC 5322 message, base64url-encoded for Gmail's `raw`.
 * The provider adds Date and Message-ID.
 */
export function buildRawMessage(mail: OutgoingMime): string {
  if (mail.to.length + mail.cc.length === 0) throw new ProviderError("invalid-request", "mime: no recipients");
  const headers = [
    `From: ${formatAddress(mail.from)}`,
    `To: ${mail.to.map(formatAddress).join(", ")}`,
    ...(mail.cc.length ? [`Cc: ${mail.cc.map(formatAddress).join(", ")}`] : []),
    `Subject: ${encodeHeaderText(mail.subject)}`,
  ];
  if (mail.reply) {
    const refs = mail.reply.references.filter((r) => MESSAGE_ID.test(r));
    if (mail.reply.inReplyTo && MESSAGE_ID.test(mail.reply.inReplyTo)) {
      headers.push(`In-Reply-To: ${mail.reply.inReplyTo}`);
      if (!refs.includes(mail.reply.inReplyTo)) refs.push(mail.reply.inReplyTo);
    }
    if (refs.length) headers.push(`References: ${refs.join(" ")}`);
  }
  headers.push(
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  );
  const body = mail.text.replace(/\r?\n/g, "\r\n");
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${wrappedBase64(body)}\r\n`).toString("base64url");
}
