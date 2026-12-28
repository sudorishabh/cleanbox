import { describe, expect, it } from "vitest";
import { buildRawMessage, encodeHeaderText, ProviderError } from "../src";

const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");
const headersOf = (raw: string) => decode(raw).split("\r\n\r\n")[0]!.split("\r\n");
const bodyOf = (raw: string) => Buffer.from(decode(raw).split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString("utf8");

const base = { from: { name: "Alex Kim", email: "alex@acme.com" }, to: ["priya@partner.com"], cc: [], subject: "Q3 review", text: "Hi Priya,\nSee you at 3.\n" };

describe("buildRawMessage", () => {
  it("writes a plain-text message with UTF-8 body", () => {
    const raw = buildRawMessage({ ...base, text: "Café at 3? — Alex" });
    expect(headersOf(raw)).toEqual([
      'From: "Alex Kim" <alex@acme.com>',
      "To: priya@partner.com",
      "Subject: Q3 review",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
    ]);
    expect(bodyOf(raw)).toBe("Café at 3? — Alex");
  });

  it("never lets a subject, name or address add a header", () => {
    const raw = buildRawMessage({ ...base, from: { name: 'Alex\r\nBcc: evil@x.com', email: "alex@acme.com" }, subject: "Hi\r\nBcc: evil@x.com" });
    const headers = headersOf(raw);
    expect(headers.some((h) => h.startsWith("Bcc:"))).toBe(false);
    expect(headers).toContain("Subject: Hi Bcc: evil@x.com");
    expect(() => buildRawMessage({ ...base, to: ["priya@partner.com\r\nBcc: evil@x.com"] })).toThrow(ProviderError);
    expect(() => buildRawMessage({ ...base, to: ["not an address"] })).toThrow(ProviderError);
    expect(() => buildRawMessage({ ...base, to: [], cc: [] })).toThrow(ProviderError);
  });

  it("encodes non-ASCII subjects and names as encoded words", () => {
    const subject = "Réunion trimestrielle — résultats et prochaines étapes pour l'équipe";
    const encoded = encodeHeaderText(subject);
    expect(encoded).toMatch(/^=\?UTF-8\?B\?/);
    for (const word of encoded.split(" ")) expect(word.length).toBeLessThanOrEqual(75);
    const decoded = encoded
      .split(" ")
      .map((w) => Buffer.from(w.slice(10, -2), "base64").toString("utf8"))
      .join("");
    expect(decoded).toBe(subject);
  });

  it("threads a reply with In-Reply-To and References, keeping only real message ids", () => {
    const raw = buildRawMessage({
      ...base,
      reply: { providerThreadId: "t1", inReplyTo: "<b@mail.com>", references: ["<a@mail.com>", "bad\r\nX: y"] },
    });
    const headers = headersOf(raw);
    expect(headers).toContain("In-Reply-To: <b@mail.com>");
    expect(headers).toContain("References: <a@mail.com> <b@mail.com>");
    expect(headers.some((h) => h.startsWith("X:"))).toBe(false);
  });
});
