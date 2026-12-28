import type { GmailMessage, GmailPart } from "../src/gmail/parse";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const h = (name: string, value: string) => ({ name, value });

/** A reply from Priya with a PDF and an invite, in the shape threads.get returns (no body data). */
export const meetingMessage: GmailMessage = {
  id: "m2",
  threadId: "t1",
  labelIds: ["INBOX", "UNREAD", "IMPORTANT", "CATEGORY_PERSONAL"],
  snippet: "Can we move Thursday&#39;s review to 3pm? Agenda &amp; deck attached",
  internalDate: "1798300000000",
  payload: {
    mimeType: "multipart/mixed",
    headers: [
      h("From", '"Shah, Priya" <Priya.Shah@Acme.com>'),
      h("To", "alex@example.com, \"Sam Lee\" <sam@example.com>"),
      h("Cc", "ops@acme.com"),
      h("Subject", "Re: Q3 review"),
      h("Message-ID", "<abc123@mail.acme.com>"),
      h("In-Reply-To", "<first@mail.example.com>"),
    ],
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/plain", body: { size: 120 } },
          { mimeType: "text/html", body: { size: 400 } },
          { mimeType: "text/calendar", body: { size: 900 } },
        ],
      },
      {
        mimeType: "application/pdf",
        filename: "deck.pdf",
        headers: [h("Content-Disposition", 'attachment; filename="deck.pdf"')],
        body: { size: 204800, attachmentId: "att-1" },
      },
      {
        mimeType: "image/png",
        filename: "logo.png",
        headers: [h("Content-Disposition", "inline"), h("Content-ID", "<logo>")],
        body: { size: 3000, attachmentId: "att-2" },
      },
    ],
  },
};

export const sentMessage: GmailMessage = {
  id: "m1",
  threadId: "t1",
  labelIds: ["SENT"],
  snippet: "Sharing the Q3 numbers",
  internalDate: "1798200000000",
  payload: {
    mimeType: "text/plain",
    headers: [h("From", "Alex <alex@example.com>"), h("To", "priya.shah@acme.com"), h("Subject", "Q3 review")],
    body: { size: 40 },
  },
};

export const newsletter: GmailMessage = {
  id: "m9",
  threadId: "t9",
  labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
  snippet: "50% off this week",
  internalDate: "1798100000000",
  payload: {
    mimeType: "text/html",
    headers: [
      h("From", "Shop <deals@shop.example>"),
      h("To", "alex@example.com"),
      h("Subject", "Weekend sale"),
      h("List-Unsubscribe", "<mailto:unsub@shop.example>, <https://shop.example/u/123>"),
      h("List-Unsubscribe-Post", "List-Unsubscribe=One-Click"),
      h("List-Id", "Deals <deals.shop.example>"),
      h("Precedence", "bulk"),
    ],
    body: { size: 2000 },
  },
};

/** A full message as messages.get returns it, with body data. */
export function fullMessage(id: string, payload: GmailPart): GmailMessage {
  return { id, threadId: "t1", payload };
}

export const plainAndHtml: GmailPart = {
  mimeType: "multipart/alternative",
  parts: [
    { mimeType: "text/plain", body: { data: b64("Hi Alex,\r\nSee you Thursday.\r\n") } },
    { mimeType: "text/html", body: { data: b64("<p>Hi <b>Alex</b></p>") } },
  ],
};

export const htmlOnly: GmailPart = {
  mimeType: "text/html",
  body: {
    data: b64(
      '<style>p{color:red}</style><p>Your order <a href="https://shop.example/o/1">#1042</a> shipped.</p><img src="https://t.example/pixel"><script>alert(1)</script>',
    ),
  },
};

export const withInvite: GmailPart = {
  mimeType: "multipart/alternative",
  parts: [
    { mimeType: "text/plain", body: { data: b64("Invitation") } },
    { mimeType: "text/calendar", body: { data: b64("BEGIN:VCALENDAR\r\nEND:VCALENDAR") } },
  ],
};
