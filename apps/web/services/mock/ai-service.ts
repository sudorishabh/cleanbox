import { isSameDay } from "date-fns";
import { formatTimeOfDay } from "@/lib/dates";
import { STATUS_DEFAULTS } from "@/lib/categories";
import type { ReplyTone } from "@/lib/types";
import type { AiService, RewriteMode } from "../types";
import { connectedAccounts, findThread, getDb, visibleThreads } from "./db";
import { simulate } from "./simulate";

function greetingFor(hour: number) {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function listNames(names: string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const firstName = (name: string) => name.split(" ")[0];

const TONE_OPENERS: Record<ReplyTone, (name: string) => string> = {
  concise: (n) => `Hi ${n},`,
  friendly: (n) => `Hi ${n}!\n\nThanks so much for this, really appreciate it.`,
  formal: (n) => `Dear ${n},\n\nThank you for your message.`,
};

const TONE_CLOSERS: Record<ReplyTone, string> = {
  concise: "Thanks,\nAlex",
  friendly: "Talk soon,\nAlex",
  formal: "Kind regards,\nAlex Morgan",
};

/** Simple, deterministic text transforms standing in for a language model. */
const REWRITERS: Record<RewriteMode, (text: string) => string> = {
  shorten: (text) => {
    const paragraphs = text.split(/\n{2,}/);
    return paragraphs
      .map((p) => {
        const sentences = p.match(/[^.!?]+[.!?]*/g) ?? [p];
        return sentences.slice(0, Math.max(1, Math.ceil(sentences.length / 2))).join("").trim();
      })
      .join("\n\n");
  },
  formal: (text) =>
    text
      .replace(/\bHi\b/g, "Dear")
      .replace(/\bHey\b/g, "Dear")
      .replace(/\bThanks\b/g, "Thank you")
      .replace(/\bcan't\b/gi, "cannot")
      .replace(/\bwon't\b/gi, "will not")
      .replace(/\bI'm\b/g, "I am")
      .replace(/\bI'll\b/g, "I will")
      .replace(/\bit's\b/g, "it is")
      .replace(/\blet's\b/gi, "let us")
      .replace(/!/g, "."),
  friendly: (text) => {
    const warmed = text.replace(/\bDear\b/g, "Hi").replace(/\bKind regards\b/g, "Cheers");
    return /hope/i.test(warmed) ? warmed : warmed.replace(/^(.*?\n)/, "$1\nHope you're doing well!\n");
  },
  grammar: (text) =>
    text
      .replace(/ {2,}/g, " ")
      .replace(/\bi\b/g, "I")
      .replace(/\s+([,.!?])/g, "$1")
      .replace(/(^|[.!?]\s+)([a-z])/g, (_, p, c: string) => p + c.toUpperCase()),
  rewrite: (text) =>
    text
      .replace(/\bI wanted to\b/g, "I'd like to")
      .replace(/\bjust checking\b/gi, "checking in")
      .replace(/\bASAP\b/g, "as soon as you can")
      .replace(/\bget back to you\b/g, "follow up")
      .replace(/\bhelp\b/g, "support"),
};

export const mockAiService: AiService = {
  getBriefing() {
    return simulate(
      () => {
        const now = new Date();
        const threads = visibleThreads();
        const { meetings, followUps } = getDb();
        const connected = new Set(connectedAccounts().map((a) => a.id));

        const needsReply = threads.filter((t) => t.status === "needs_reply" && t.type !== "spam");
        const urgent = needsReply
          .filter((t) => t.priority.level === "high")
          .sort((a, b) => b.priority.score - a.priority.score)
          .slice(0, 3);
        const todays = meetings
          .filter((m) => connected.has(m.accountId) && m.change !== "cancellation" && isSameDay(new Date(m.start), now))
          .filter((m) => !m.allDay && new Date(m.end) > now)
          .sort((a, b) => a.start.localeCompare(b.start));
        const due = followUps.filter((f) => connected.has(f.accountId) && f.state === "due");

        const paragraphs: string[] = [];
        if (urgent.length) {
          const who = listNames(urgent.map((t) => firstName(t.messages[t.messages.length - 1].from.name)));
          paragraphs.push(
            `${plural(needsReply.length, "conversation")} need a reply from you. Start with ${who}: ${urgent[0].insights?.summary ?? urgent[0].subject}`,
          );
        } else if (needsReply.length) {
          paragraphs.push(`${plural(needsReply.length, "conversation")} need a reply, none of them urgent.`);
        }
        if (todays.length) {
          paragraphs.push(
            `You have ${plural(todays.length, "meeting")} left today, starting with ${todays[0].title} at ${formatTimeOfDay(todays[0].start)}.`,
          );
        }
        if (due.length) {
          const people = listNames([...new Set(due.map((f) => firstName(f.waitingOn.name)))].slice(0, 3));
          paragraphs.push(
            `${plural(due.length, "follow-up")} ${due.length === 1 ? "is" : "are"} due. ${people} still haven't replied, and nudge drafts are ready.`,
          );
        }
        if (!paragraphs.length) paragraphs.push(`Nothing needs you right now. ${STATUS_DEFAULTS.done.description}.`);

        return { generatedAt: now.toISOString(), greeting: `${greetingFor(now.getHours())}, Alex`, paragraphs };
      },
      { latency: 1100 },
    );
  },

  // Sample threads carry their summary and replies; these answer for any that don't.
  getSummary(threadId) {
    return simulate(() => findThread(threadId).insights?.summary ?? null, { latency: 700 });
  },

  getSmartReplies(threadId) {
    return simulate(
      () => findThread(threadId).insights?.smartReplies ?? (["Thanks, got it.", "Can we talk about this tomorrow?", "Could you send more details?"] as [string, string, string]),
      { latency: 600 },
    );
  },

  draftReply(threadId, tone) {
    return simulate(
      () => {
        const thread = findThread(threadId);
        const last = [...thread.messages].reverse().find((m) => !m.isFromMe) ?? thread.messages[0];
        const reply = thread.insights?.smartReplies?.[0] ?? "Thanks for the note.";
        const items = thread.insights?.actionItems ?? [];
        const plan = items.length
          ? `\n\nHere's where things stand:\n${items.map((i) => `- ${i.text}`).join("\n")}`
          : "";
        return `${TONE_OPENERS[tone](firstName(last.from.name))}\n\n${reply}${plan}\n\n${TONE_CLOSERS[tone]}`;
      },
      { latency: 1400 },
    );
  },

  rewrite(text, mode) {
    return simulate(() => REWRITERS[mode](text), { latency: 900 });
  },

  draftNudge(followUpId, tone) {
    return simulate(
      () => {
        const followUp = getDb().followUps.find((f) => f.id === followUpId);
        if (!followUp) throw new Error(`Follow-up ${followUpId} not found`);
        if (followUp.suggestedNudge) return followUp.suggestedNudge;
        const { subject } = findThread(followUp.threadId);
        return `${TONE_OPENERS[tone](firstName(followUp.waitingOn.name)).split("\n")[0]}\n\nFollowing up on "${subject}". Any update when you get a moment?\n\n${TONE_CLOSERS[tone]}`;
      },
      { latency: 1000 },
    );
  },
};
