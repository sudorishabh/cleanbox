import type { ProviderMessageMeta } from "@clearbox/providers";

export const ME = "alex@example.com";
export const NOW = new Date("2026-12-28T12:00:00Z");
export const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

let n = 0;
/** A received, unread inbox message from Priya to me, unless overridden. */
export function meta(over: Partial<ProviderMessageMeta> = {}): ProviderMessageMeta {
  n++;
  return {
    providerMessageId: `m${n}`,
    providerThreadId: "t1",
    subject: "Q3 review",
    snippet: "Can we move the review to 3pm?",
    from: { name: "Priya Shah", email: "priya@acme.com" },
    to: [{ email: ME }],
    cc: [],
    sentAt: hoursAgo(2),
    sentByUser: false,
    labels: ["INBOX", "UNREAD"],
    inInbox: true,
    isSpam: false,
    isRead: false,
    isStarred: false,
    attachments: [],
    automated: false,
    hasCalendarPart: false,
    ...over,
  };
}

export const mine = (over: Partial<ProviderMessageMeta> = {}) =>
  meta({ from: { name: "Alex", email: ME }, to: [{ email: "priya@acme.com" }], sentByUser: true, isRead: true, labels: ["SENT"], inInbox: false, ...over });
