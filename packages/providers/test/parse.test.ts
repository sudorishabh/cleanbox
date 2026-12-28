import { describe, expect, it } from "vitest";
import { decodeEntities, extractBody, htmlToText, parseAddressList, toMessageMeta } from "../src/gmail/parse";
import { htmlOnly, meetingMessage, newsletter, plainAndHtml, sentMessage, withInvite } from "./fixtures";

describe("parseAddressList", () => {
  it("reads names, quoted commas and bare addresses, lower-casing the address", () => {
    expect(parseAddressList('"Shah, Priya" <Priya@Acme.com>, sam@example.com, Bob <bob@x.io>')).toEqual([
      { name: "Shah, Priya", email: "priya@acme.com" },
      { email: "sam@example.com" },
      { name: "Bob", email: "bob@x.io" },
    ]);
  });

  it("drops entries that aren't addresses", () => {
    expect(parseAddressList("undisclosed-recipients:;, ok@x.io")).toEqual([{ email: "ok@x.io" }]);
    expect(parseAddressList(undefined)).toEqual([]);
  });
});

describe("decodeEntities", () => {
  it("decodes the entities Gmail puts in snippets", () => {
    expect(decodeEntities("Q&amp;A &lt;3 it&#39;s &#x2014; &quot;ok&quot; &bogus;")).toBe('Q&A <3 it\'s — "ok" &bogus;');
  });
});

describe("toMessageMeta", () => {
  it("reads headers, labels, attachments and the calendar part", () => {
    const meta = toMessageMeta(meetingMessage);
    expect(meta).toMatchObject({
      providerMessageId: "m2",
      providerThreadId: "t1",
      internetMessageId: "abc123@mail.acme.com",
      inReplyTo: "first@mail.example.com",
      subject: "Re: Q3 review",
      snippet: "Can we move Thursday's review to 3pm? Agenda & deck attached",
      from: { name: "Shah, Priya", email: "priya.shah@acme.com" },
      cc: [{ email: "ops@acme.com" }],
      sentAt: new Date(1798300000000),
      sentByUser: false,
      inInbox: true,
      isRead: false,
      isStarred: false,
      isSpam: false,
      hasCalendarPart: true,
      automated: false,
      providerCategoryHint: "focused",
    });
    expect(meta.to).toHaveLength(2);
    // The inline logo isn't an attachment.
    expect(meta.attachments).toEqual([{ filename: "deck.pdf", mimeType: "application/pdf", sizeBytes: 204800 }]);
  });

  it("marks my own sent mail", () => {
    expect(toMessageMeta(sentMessage)).toMatchObject({ sentByUser: true, inInbox: false, isRead: true });
  });

  it("reads unsubscribe, list and bulk headers", () => {
    expect(toMessageMeta(newsletter)).toMatchObject({
      listUnsubscribe: { url: "https://shop.example/u/123", mailto: "mailto:unsub@shop.example", oneClick: true },
      listId: "Deals <deals.shop.example>",
      automated: true,
      providerCategoryHint: "promotions",
    });
  });
});

describe("extractBody", () => {
  it("prefers the plain-text part", () => {
    expect(extractBody(plainAndHtml).text).toBe("Hi Alex,\nSee you Thursday.");
  });

  it("converts HTML to text without scripts, styles or tracking images", () => {
    const { text } = extractBody(htmlOnly);
    expect(text).toContain("Your order #1042 [https://shop.example/o/1] shipped.");
    expect(text).not.toMatch(/alert|color:red|pixel/);
  });

  it("survives deeply nested hostile HTML", () => {
    const deep = "<div>".repeat(20000) + "hidden payload" + "</div>".repeat(20000);
    const started = Date.now();
    expect(() => htmlToText(deep)).not.toThrow();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("returns an inline calendar part", () => {
    expect(extractBody(withInvite).calendarIcs).toContain("BEGIN:VCALENDAR");
  });
});
