import {
  BriefingWire,
  checkBriefing,
  checkSearchFilter,
  checkSmartReplies,
  checkSummary,
  checkText,
  SearchFilterWire,
  SmartRepliesWire,
  SummaryWire,
  TextWire,
  type AiEffort,
  type AiModel,
  type NamedRef,
  type ReplyTone,
  type ThreadFilter,
} from "@clearbox/shared";
import type { z } from "zod";
import type { CallInfo } from "../classify/classify";
import { cap, dateIn, escapeXml, formatPerson, ownText, type ClassifyThreadInput, type PersonRef } from "../classify/input";
import type { AiFeature, LlmProvider } from "../provider";
import {
  BRIEFING_PROMPT,
  DRAFT_REPLY_PROMPT,
  NUDGE_PROMPT,
  REWRITE_PROMPT,
  SEARCH_PROMPT,
  SMART_REPLIES_PROMPT,
  SUMMARY_PROMPT,
} from "./prompts";

/** Which model and effort a feature runs at (design §5: fast, search or strong). */
export interface FeatureSettings {
  model: AiModel;
  effort: AiEffort;
}

/**
 * Every call reports what it cost, answered or not. A refusal, a cut-off answer or one that
 * fails its check gives no output; on-demand features show a clear error and don't retry.
 */
export type FeatureResult<T> =
  | { ok: true; output: T; call: CallInfo }
  | { ok: false; reason: "refusal" | "incomplete" | "invalid_output"; call: CallInfo };

/** The user, as the on-demand prompts see them. */
export interface FeatureUser {
  name: string;
  timeZone: string;
}

/** Summaries read up to the last six messages, about 4,000 tokens in all (design §5). */
export const SUMMARY_MAX_MESSAGES = 6;
export const SUMMARY_MESSAGE_MAX_CHARS = 2_500;
/** Drafts read the last three. */
export const DRAFT_MAX_MESSAGES = 3;
export const DRAFT_MESSAGE_MAX_CHARS = 2_000;
export const SMART_REPLY_MESSAGE_MAX_CHARS = 4_000;
/** The longest text the rewrite tools accept. */
export const REWRITE_MAX_CHARS = 8_000;
export const SEARCH_MAX_CHARS = 300;

/** Thread text this short reads faster than any summary of it, so none is made. */
export const SUMMARY_MIN_CHARS = 400;

export type RewriteMode = "rewrite" | "shorten" | "formal" | "friendly" | "grammar";

async function run<W, T>(
  provider: LlmProvider,
  settings: FeatureSettings,
  feature: AiFeature,
  instructions: string,
  input: string[],
  schema: { wire: z.ZodType<W>; name: string },
  maxOutputTokens: number,
  check: (wire: W) => T | null,
): Promise<FeatureResult<T>> {
  const result = await provider.structured({
    feature,
    model: settings.model,
    effort: settings.effort,
    instructions,
    input,
    schema: schema.wire,
    schemaName: schema.name,
    maxOutputTokens,
  });
  const call: CallInfo = { model: settings.model, usage: result.usage, latencyMs: result.latencyMs, responseId: result.responseId };
  if (!result.ok) return { ok: false, reason: result.reason, call };
  const output = check(result.output);
  return output === null ? { ok: false, reason: "invalid_output", call } : { ok: true, output, call };
}

/** "2027-01-08 14:44" in the user's time zone. */
export function localDateTime(timeZone: string, d: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}

const who = (m: { fromMe: boolean; from: PersonRef }) => (m.fromMe ? `me (${formatPerson(m.from)})` : formatPerson(m.from));

/** The user's own words in each message, oldest first, inside <thread>. */
export function buildThreadBlock(
  thread: ClassifyThreadInput,
  user: FeatureUser,
  limits: { maxMessages: number; perMessageChars: number },
): string {
  const recent = thread.messages.slice(-limits.maxMessages);
  const lines = [`<thread subject="${escapeXml(cap(thread.subject, 300))}">`];
  for (const m of recent) {
    const text = cap(ownText(m.text), limits.perMessageChars);
    lines.push(`<message from="${escapeXml(who(m))}" date="${localDateTime(user.timeZone, m.sentAt)}">`);
    lines.push(escapeXml(text));
    lines.push("</message>");
  }
  lines.push("</thread>");
  return lines.join("\n");
}

const userLine = (user: FeatureUser, extra: string[] = []) =>
  ["<user>", `Name: ${escapeXml(user.name)}`, `Time zone: ${escapeXml(user.timeZone)}`, ...extra, "</user>"].join("\n");

/** True when the thread has enough text to be worth summarizing. */
export function worthSummarizing(thread: ClassifyThreadInput): boolean {
  const recent = thread.messages.slice(-SUMMARY_MAX_MESSAGES);
  return recent.reduce((n, m) => n + ownText(m.text).length, 0) >= SUMMARY_MIN_CHARS;
}

export function summarizeThread(
  provider: LlmProvider,
  settings: FeatureSettings,
  user: FeatureUser,
  thread: ClassifyThreadInput,
): Promise<FeatureResult<string>> {
  const block = buildThreadBlock(thread, user, { maxMessages: SUMMARY_MAX_MESSAGES, perMessageChars: SUMMARY_MESSAGE_MAX_CHARS });
  return run(provider, settings, "summary", SUMMARY_PROMPT, [userLine(user), block], { wire: SummaryWire, name: "summary" }, 1_200, checkSummary);
}

export function suggestReplies(
  provider: LlmProvider,
  settings: FeatureSettings,
  user: FeatureUser,
  thread: ClassifyThreadInput,
  tone: ReplyTone,
): Promise<FeatureResult<[string, string, string]>> {
  const block = buildThreadBlock(thread, user, { maxMessages: 1, perMessageChars: SMART_REPLY_MESSAGE_MAX_CHARS });
  return run(
    provider,
    settings,
    "smart_replies",
    SMART_REPLIES_PROMPT,
    [userLine(user, [`Tone: ${tone}`]), block],
    { wire: SmartRepliesWire, name: "smart_replies" },
    800,
    checkSmartReplies,
  );
}

export function draftReply(
  provider: LlmProvider,
  settings: FeatureSettings,
  user: FeatureUser,
  thread: ClassifyThreadInput,
  tone: ReplyTone,
): Promise<FeatureResult<string>> {
  const block = buildThreadBlock(thread, user, { maxMessages: DRAFT_MAX_MESSAGES, perMessageChars: DRAFT_MESSAGE_MAX_CHARS });
  return run(
    provider,
    settings,
    "draft",
    DRAFT_REPLY_PROMPT,
    [userLine(user, [`Tone: ${tone}`]), block],
    { wire: TextWire, name: "draft" },
    2_500,
    (w) => checkText(w),
  );
}

/** A follow-up to someone who hasn't replied to the user's last message. */
export function draftNudge(
  provider: LlmProvider,
  settings: FeatureSettings,
  user: FeatureUser,
  thread: ClassifyThreadInput,
  p: { tone: ReplyTone; waitingOn: string },
): Promise<FeatureResult<string>> {
  const block = buildThreadBlock(thread, user, { maxMessages: DRAFT_MAX_MESSAGES, perMessageChars: DRAFT_MESSAGE_MAX_CHARS });
  return run(
    provider,
    settings,
    "nudge",
    NUDGE_PROMPT,
    [userLine(user, [`Tone: ${p.tone}`, `Waiting on: ${p.waitingOn}`]), block],
    { wire: TextWire, name: "nudge" },
    1_500,
    (w) => checkText(w),
  );
}

export function rewriteText(
  provider: LlmProvider,
  settings: FeatureSettings,
  text: string,
  mode: RewriteMode,
): Promise<FeatureResult<string>> {
  const input = [`<mode>${mode}</mode>`, `<text>\n${escapeXml(cap(text, REWRITE_MAX_CHARS))}\n</text>`];
  return run(provider, settings, "rewrite", REWRITE_PROMPT, input, { wire: TextWire, name: "rewrite" }, 3_000, (w) =>
    checkText(w, REWRITE_MAX_CHARS),
  );
}

export interface SearchContext {
  timeZone: string;
  now: Date;
  accounts: NamedRef[];
  labels: NamedRef[];
}

/** The model fills a filter; names are matched to ids afterwards (design §5: the LLM never writes SQL). */
export function parseSearch(
  provider: LlmProvider,
  settings: FeatureSettings,
  text: string,
  ctx: SearchContext,
): Promise<FeatureResult<ThreadFilter>> {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: ctx.timeZone, weekday: "long" }).format(ctx.now);
  const context = [
    "<context>",
    `Today: ${dateIn(ctx.timeZone, ctx.now)} (${weekday})`,
    `Time zone: ${escapeXml(ctx.timeZone)}`,
    `Accounts: ${ctx.accounts.length ? ctx.accounts.map((a) => escapeXml(a.name)).join(", ") : "none"}`,
    `Labels: ${ctx.labels.length ? ctx.labels.map((l) => escapeXml(l.name)).join(", ") : "none"}`,
    "</context>",
  ].join("\n");
  const query = `<query>${escapeXml(cap(text.trim(), SEARCH_MAX_CHARS))}</query>`;
  return run(provider, settings, "search", SEARCH_PROMPT, [context, query], { wire: SearchFilterWire, name: "search_filter" }, 600, (w) =>
    checkSearchFilter(w, { accounts: ctx.accounts, labels: ctx.labels, timeZone: ctx.timeZone }),
  );
}

/** What the briefing is written from: metadata Clearbox already has, never message bodies. */
export interface BriefingFacts {
  user: FeatureUser;
  now: Date;
  counts: { needsReply: number; waiting: number; followUpDue: number; highPriority: number; unread: number };
  /** Most important first; at most 8 are sent. */
  threads: { status: string; priority: string; from: string; subject: string; reason: string }[];
  /** Today's, in start order; at most 8 are sent. */
  meetings: { title: string; start: Date; end: Date; allDay: boolean; location: string | null }[];
}

export const BRIEFING_MAX_ITEMS = 8;

export function buildBriefingFacts(facts: BriefingFacts): string {
  const tz = facts.user.timeZone;
  const time = (d: Date) => localDateTime(tz, d).slice(11);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(facts.now);
  const c = facts.counts;
  const lines = [
    "<briefing_facts>",
    `Date: ${dateIn(tz, facts.now)} (${weekday})`,
    `Name: ${escapeXml(facts.user.name)}`,
    `Counts: needs_reply=${c.needsReply} waiting=${c.waiting} follow_up_due=${c.followUpDue} high_priority=${c.highPriority} unread=${c.unread}`,
    "<threads>",
  ];
  for (const t of facts.threads.slice(0, BRIEFING_MAX_ITEMS)) {
    lines.push(
      `<thread status="${t.status}" priority="${t.priority}" from="${escapeXml(cap(t.from, 80))}" subject="${escapeXml(cap(t.subject, 120))}" reason="${escapeXml(cap(t.reason, 160))}" />`,
    );
  }
  lines.push("</threads>", "<meetings_today>");
  for (const m of facts.meetings.slice(0, BRIEFING_MAX_ITEMS)) {
    const when = m.allDay ? "all day" : `${time(m.start)}–${time(m.end)}`;
    const where = m.location ? ` location="${escapeXml(cap(m.location, 80))}"` : "";
    lines.push(`<meeting title="${escapeXml(cap(m.title, 120))}" time="${when}"${where} />`);
  }
  lines.push("</meetings_today>", "</briefing_facts>");
  return lines.join("\n");
}

export function writeBriefing(provider: LlmProvider, settings: FeatureSettings, facts: BriefingFacts): Promise<FeatureResult<string[]>> {
  return run(provider, settings, "briefing", BRIEFING_PROMPT, [buildBriefingFacts(facts)], { wire: BriefingWire, name: "briefing" }, 1_200, checkBriefing);
}

/** "Good morning, Alex", by the user's local hour. Written by Clearbox, not the model. */
export function greetingFor(user: FeatureUser, now: Date): string {
  const hour = Number(localDateTime(user.timeZone, now).slice(11, 13));
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  const first = user.name.trim().split(/\s+/)[0];
  return first ? `Good ${part}, ${first}` : `Good ${part}`;
}
