import { z } from "zod";
import { ACTION_STATUSES, EMAIL_TYPES, PRIORITY_LEVELS, type ThreadFilter } from "../domain";

/**
 * Output schemas for the on-demand AI features (design §5). As with classification, the
 * model is held to a "wire" shape that strict structured outputs accept, and its answer is
 * then trimmed and checked here. A check that fails means "no usable answer": the caller
 * shows a clear error and never retries in a loop.
 */

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** At most this many words in a thread summary. */
export const SUMMARY_MAX_WORDS = 70;

export const SummaryWire = z.object({ summary: z.string() });
export type SummaryWire = z.infer<typeof SummaryWire>;

/** A summary of 1 to 70 words on one line, or null. */
export function checkSummary(wire: SummaryWire): string | null {
  const words = clean(wire.summary).split(" ").filter(Boolean);
  if (words.length === 0) return null;
  if (words.length <= SUMMARY_MAX_WORDS) return words.join(" ");
  return `${words.slice(0, SUMMARY_MAX_WORDS).join(" ").replace(/[.,;:]$/, "")}…`;
}

export const SMART_REPLY_MAX_CHARS = 120;

export const SmartRepliesWire = z.object({ replies: z.array(z.string()) });
export type SmartRepliesWire = z.infer<typeof SmartRepliesWire>;

/** Exactly three short, different replies, or null. */
export function checkSmartReplies(wire: SmartRepliesWire): [string, string, string] | null {
  const seen = new Set<string>();
  const replies: string[] = [];
  for (const raw of wire.replies) {
    const reply = clip(clean(raw), SMART_REPLY_MAX_CHARS);
    const key = reply.toLowerCase();
    if (!reply || seen.has(key)) continue;
    seen.add(key);
    replies.push(reply);
  }
  return replies.length >= 3 ? [replies[0]!, replies[1]!, replies[2]!] : null;
}

/** Drafts and rewrites: plain text, paragraphs kept. */
export const TextWire = z.object({ text: z.string() });
export type TextWire = z.infer<typeof TextWire>;

export const DRAFT_MAX_CHARS = 4_000;

export function checkText(wire: TextWire, max = DRAFT_MAX_CHARS): string | null {
  const text = wire.text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text ? clip(text, max) : null;
}

/** The daily briefing's body; the greeting is written by Clearbox, not the model. */
export const BriefingWire = z.object({ paragraphs: z.array(z.string()) });
export type BriefingWire = z.infer<typeof BriefingWire>;

export const BRIEFING_MAX_PARAGRAPHS = 3;
export const BRIEFING_PARAGRAPH_MAX_CHARS = 400;

export function checkBriefing(wire: BriefingWire): string[] | null {
  const paragraphs = wire.paragraphs
    .map((p) => clip(clean(p), BRIEFING_PARAGRAPH_MAX_CHARS))
    .filter(Boolean)
    .slice(0, BRIEFING_MAX_PARAGRAPHS);
  return paragraphs.length ? paragraphs : null;
}

/**
 * Natural-language search. The model fills a filter; it never writes a query. Accounts and
 * labels are named, then matched to ids here, so the model can't reach anything else.
 * Dates are local calendar days (YYYY-MM-DD) in the user's time zone.
 */
export const SearchFilterWire = z.object({
  statuses: z.array(z.enum(ACTION_STATUSES)),
  types: z.array(z.enum(EMAIL_TYPES)),
  priorities: z.array(z.enum(PRIORITY_LEVELS)),
  account_names: z.array(z.string()),
  label_names: z.array(z.string()),
  vip_only: z.boolean(),
  unread_only: z.boolean(),
  has_attachment: z.boolean(),
  date_from: z.string().nullable(),
  date_to: z.string().nullable(),
  from: z.string().nullable(),
  query: z.string().nullable(),
});
export type SearchFilterWire = z.infer<typeof SearchFilterWire>;

export interface NamedRef {
  id: string;
  name: string;
}

export interface SearchScope {
  accounts: NamedRef[];
  labels: NamedRef[];
  timeZone: string;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The instant a local calendar day starts in `timeZone` ("2027-01-13" in Asia/Kolkata → 2027-01-12T18:30Z). */
export function zonedDayStart(ymd: string, timeZone: string): Date | null {
  const m = DAY.exec(ymd);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const guess = Date.UTC(y, mo - 1, d);
  const check = new Date(guess);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  // Two passes settle the offset across a daylight-saving change.
  let t = guess - offsetMs(guess, timeZone);
  t = guess - offsetMs(t, timeZone);
  return new Date(t);
}

/** How far `timeZone`'s wall clock is ahead of UTC at instant `t`. */
function offsetMs(t: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - Math.floor(t / 1000) * 1000;
}

const byName = (refs: NamedRef[], names: string[]) => {
  const wanted = new Set(names.map((n) => clean(n).toLowerCase()).filter(Boolean));
  return refs.filter((r) => wanted.has(r.name.toLowerCase())).map((r) => r.id);
};

const unique = <T>(items: T[]) => [...new Set(items)];

/** Turns the model's filter into a ThreadFilter; unknown names and bad dates are dropped. */
export function checkSearchFilter(wire: SearchFilterWire, scope: SearchScope): ThreadFilter {
  const filter: ThreadFilter = {};
  if (wire.statuses.length) filter.statuses = unique(wire.statuses);
  if (wire.types.length) filter.types = unique(wire.types);
  if (wire.priorities.length) filter.priorities = unique(wire.priorities);
  const accountIds = byName(scope.accounts, wire.account_names);
  if (accountIds.length) filter.accountIds = accountIds;
  const labelIds = byName(scope.labels, wire.label_names);
  if (labelIds.length) filter.labelIds = labelIds;
  if (wire.vip_only) filter.vipOnly = true;
  if (wire.unread_only) filter.unreadOnly = true;
  if (wire.has_attachment) filter.hasAttachment = true;

  const from = wire.date_from ? zonedDayStart(wire.date_from, scope.timeZone) : null;
  const toStart = wire.date_to ? zonedDayStart(wire.date_to, scope.timeZone) : null;
  // "to" covers the whole of its day: up to the start of the next one.
  const to = toStart && wire.date_to ? nextDayStart(wire.date_to, scope.timeZone) : null;
  if (from || to) {
    filter.dateRange = {};
    if (from) filter.dateRange.from = from.toISOString();
    if (to && (!from || to > from)) filter.dateRange.to = new Date(to.getTime() - 1).toISOString();
  }

  const sender = wire.from && clip(clean(wire.from), 200);
  if (sender) filter.from = sender;
  const query = wire.query && clip(clean(wire.query), 500);
  if (query) filter.query = query;
  return filter;
}

function nextDayStart(ymd: string, timeZone: string): Date | null {
  const m = DAY.exec(ymd);
  if (!m) return null;
  const next = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  return zonedDayStart(next.toISOString().slice(0, 10), timeZone);
}
