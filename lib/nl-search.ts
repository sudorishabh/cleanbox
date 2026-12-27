import {
  endOfDay,
  endOfMonth,
  endOfWeek,
  startOfDay,
  startOfMonth,
  startOfWeek,
  subDays,
  subMonths,
  subWeeks,
} from "date-fns";
import type { ActionStatus, EmailType, ThreadFilter } from "@/lib/types";

/**
 * Mock natural-language search. Recognised phrases become structured filter
 * fields (shown as chips); whatever is left becomes free-text query.
 * A real implementation would call an LLM behind the same signature.
 */
const TYPE_WORDS: Array<[RegExp, EmailType]> = [
  [/\b(invoices?|receipts?|bills?|orders?|payments?)\b/, "receipt"],
  [/\b(meetings?|invites?|invitations?|calls?)\b/, "meeting"],
  [/\b(events?|webinars?|conferences?|deadlines?)\b/, "event"],
  [/\b(tasks?|requests?|to-?dos?)\b/, "task"],
  [/\b(newsletters?|digests?)\b/, "newsletter"],
  [/\b(promotions?|promos?|deals?|offers?|sales?)\b/, "promotion"],
  [/\b(spam|junk|phishing)\b/, "spam"],
];

const STATUS_WORDS: Array<[RegExp, ActionStatus]> = [
  [/\b(needs? (a )?reply|unanswered|to reply|reply needed)\b/, "needs_reply"],
  [/\b(waiting( on( others)?)?|awaiting|no reply yet)\b/, "waiting"],
  [/\b(follow[- ]?ups?( due)?|overdue|nudge)\b/, "follow_up_due"],
  [/\b(reminders?|snoozed)\b/, "reminder"],
  [/\b(fyi|no action)\b/, "fyi"],
  [/\b(done|archived|completed)\b/, "done"],
];

interface ParseContext {
  now: Date;
  /** Maps account words ("work", "gmail") to account ids. */
  accountAliases: Record<string, string>;
}

export function parseNaturalLanguage(input: string, ctx: ParseContext): ThreadFilter {
  let text = ` ${input.toLowerCase().trim()} `;
  const filter: ThreadFilter = {};
  const consume = (re: RegExp) => {
    text = text.replace(re, " ");
  };

  // Sender: "from amazon", "from lena fischer" (stops at a date or keyword phrase)
  const fromMatch = text.match(
    /\bfrom ([a-z0-9@.\-' ]+?)(?= (last|this|past|today|yesterday|with|that|which|about|in|on)\b| *$)/,
  );
  if (fromMatch) {
    filter.from = fromMatch[1].trim();
    text = text.replace(fromMatch[0], " ");
  }

  // Dates
  const { now } = ctx;
  const dateRules: Array<[RegExp, () => { from: Date; to: Date }]> = [
    [/\btoday\b/, () => ({ from: startOfDay(now), to: endOfDay(now) })],
    [/\byesterday\b/, () => ({ from: startOfDay(subDays(now, 1)), to: endOfDay(subDays(now, 1)) })],
    [/\bthis week\b/, () => ({ from: startOfWeek(now), to: endOfDay(now) })],
    [/\blast week\b/, () => ({ from: startOfWeek(subWeeks(now, 1)), to: endOfWeek(subWeeks(now, 1)) })],
    [/\bthis month\b/, () => ({ from: startOfMonth(now), to: endOfDay(now) })],
    [/\blast month\b/, () => ({ from: startOfMonth(subMonths(now, 1)), to: endOfMonth(subMonths(now, 1)) })],
  ];
  for (const [re, range] of dateRules) {
    if (re.test(text)) {
      const r = range();
      filter.dateRange = { from: r.from.toISOString(), to: r.to.toISOString() };
      consume(re);
      break;
    }
  }
  const pastDays = text.match(/\b(?:past|last) (\d{1,3}) days?\b/);
  if (pastDays && !filter.dateRange) {
    filter.dateRange = { from: startOfDay(subDays(now, Number(pastDays[1]))).toISOString(), to: now.toISOString() };
    text = text.replace(pastDays[0], " ");
  }

  for (const [re, type] of TYPE_WORDS) {
    if (re.test(text)) {
      filter.types = [...(filter.types ?? []), type];
      consume(re);
    }
  }
  for (const [re, status] of STATUS_WORDS) {
    if (re.test(text)) {
      filter.statuses = [...(filter.statuses ?? []), status];
      consume(re);
    }
  }

  if (/\bunread\b/.test(text)) {
    filter.unreadOnly = true;
    consume(/\bunread\b/);
  }
  if (/\b(with |has )?attachments?\b/.test(text)) {
    filter.hasAttachment = true;
    consume(/\b(with |has )?attachments?\b/);
  }
  if (/\b(vip|important people)\b/.test(text)) {
    filter.vipOnly = true;
    consume(/\b(vip|important people)\b/);
  }
  if (/\b(urgent|important|high priority)\b/.test(text)) {
    filter.priorities = ["high"];
    consume(/\b(urgent|important|high priority)\b/);
  }

  for (const [alias, accountId] of Object.entries(ctx.accountAliases)) {
    const re = new RegExp(`\\b${alias}\\b`);
    if (re.test(text)) {
      filter.accountIds = [...new Set([...(filter.accountIds ?? []), accountId])];
      consume(re);
    }
  }

  // Strip filler words; anything left is a free-text query.
  const rest = text
    .replace(/\b(show|me|all|my|the|emails?|mail|messages?|in|on|for|with|that|which|are|is|and|any)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (rest) filter.query = rest;

  return filter;
}
