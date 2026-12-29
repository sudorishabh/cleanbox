import { z } from "zod";
import type { EmailType } from "../domain";

/** Models Clearbox may call (design §5). Config validation rejects anything else. */
export const AI_MODELS = ["gpt-6-luna", "gpt-6.1-sol"] as const;
export type AiModel = (typeof AI_MODELS)[number];

export const AI_EFFORTS = ["none", "minimal", "low", "medium", "high"] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];

export const CLASSIFIED_TYPES = ["meeting", "event", "task", "newsletter", "receipt", "promotion", "spam", "none"] as const;
export type ClassifiedType = (typeof CLASSIFIED_TYPES)[number];

const datetime = z.iso.datetime({ offset: true });

/** What a classification must satisfy before it's used (design §5, output schema). */
export const ClassificationOutput = z.object({
  type: z.enum(CLASSIFIED_TYPES),
  response_expectation: z.enum(["from_me", "from_others", "none"]),
  priority: z.object({
    level: z.enum(["high", "medium", "low"]),
    reasons: z.array(z.string().max(80)).max(3),
  }),
  action_items: z.array(z.object({ text: z.string().min(1).max(140), due: datetime.nullable() })).max(5),
  meeting: z
    .object({
      title: z.string().max(120),
      start: datetime,
      end: datetime,
      all_day: z.boolean(),
      location: z.string().max(200).nullable(),
      join_url: z.url({ protocol: /^https?$/ }).nullable(),
      change: z.enum(["invite", "reschedule", "cancellation", "update"]),
    })
    .nullable(),
  reason: z.string().max(200),
  confidence: z.number().min(0).max(1),
});
export type ClassificationOutput = z.infer<typeof ClassificationOutput>;

/**
 * The same shape without the limits strict structured outputs won't take (lengths,
 * counts, ranges and formats). The model is held to this; its answer is then checked
 * against ClassificationOutput.
 */
export const ClassificationWire = z.object({
  type: z.enum(CLASSIFIED_TYPES),
  response_expectation: z.enum(["from_me", "from_others", "none"]),
  priority: z.object({ level: z.enum(["high", "medium", "low"]), reasons: z.array(z.string()) }),
  action_items: z.array(z.object({ text: z.string(), due: z.string().nullable() })),
  meeting: z
    .object({
      title: z.string(),
      start: z.string(),
      end: z.string(),
      all_day: z.boolean(),
      location: z.string().nullable(),
      join_url: z.string().nullable(),
      change: z.enum(["invite", "reschedule", "cancellation", "update"]),
    })
    .nullable(),
  reason: z.string(),
  confidence: z.number(),
});
export type ClassificationWire = z.infer<typeof ClassificationWire>;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Checks a wire answer. Over-long text and lists are trimmed, since cutting them loses
 * nothing that matters; anything else that's wrong (a bad date, a confidence of 3) fails,
 * and the caller treats the thread as Unsure.
 */
export function checkClassification(wire: ClassificationWire): ClassificationOutput | null {
  const trimmed = {
    ...wire,
    priority: { level: wire.priority.level, reasons: wire.priority.reasons.slice(0, 3).map((r) => clip(r, 80)) },
    action_items: wire.action_items
      .filter((a) => a.text.trim())
      .slice(0, 5)
      .map((a) => ({ text: clip(a.text.trim(), 140), due: a.due })),
    meeting: wire.meeting && {
      ...wire.meeting,
      title: clip(wire.meeting.title, 120),
      location: wire.meeting.location && clip(wire.meeting.location, 200),
    },
    reason: clip(wire.reason, 200),
  };
  const parsed = ClassificationOutput.safeParse(trimmed);
  return parsed.success ? parsed.data : null;
}

/** The classifier's "none" is the app's general conversation, which has no type. */
export const toEmailType = (type: ClassifiedType): EmailType | null => (type === "none" ? null : type);
