import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ACTION_STATUSES, CLASSIFIED_TYPES } from "@clearbox/shared";
import { z } from "zod";

const Person = z.object({ name: z.string().optional(), email: z.string() });
const iso = z.iso.datetime({ offset: true });

/** One fictional, labeled thread (design §10). No real email is ever committed. */
export const EvalFixture = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** "phase1" (converted from the Phase 1 sample inboxes) or "authored". */
  source: z.enum(["phase1", "authored"]),
  account: z.enum(["work", "consulting"]),
  /** The moment the thread is classified; relative dates in the text are read against it. */
  now: iso,
  subject: z.string(),
  messages: z
    .array(
      z.object({
        from: Person,
        to: z.array(Person),
        cc: z.array(Person),
        sentAt: iso,
        fromMe: z.boolean(),
        text: z.string(),
        listUnsubscribe: z.boolean(),
        hasCalendarPart: z.boolean(),
      }),
    )
    .min(1),
  followUpDueAt: iso.optional(),
  expected: z.object({
    type: z.enum(CLASSIFIED_TYPES),
    response_expectation: z.enum(["from_me", "from_others", "none"]),
    /** After detectStatus; null when the label can't say (a thread the user parked). */
    status: z.enum(ACTION_STATUSES).nullable(),
    /** Null for bulk mail whose priority nobody would argue about. */
    priority: z.enum(["high", "medium", "low"]).nullable(),
    /** What a good answer must cover, matched by meaning words, not wording. */
    action_items: z.array(z.string()),
    /** Checked only when the email states an exact time. End and change are null when it doesn't say. */
    meeting: z
      .object({ start: iso, end: iso.nullable(), change: z.enum(["invite", "reschedule", "cancellation", "update"]).nullable() })
      .nullable(),
  }),
});
export type EvalFixture = z.infer<typeof EvalFixture>;

export const FIXTURES_DIR = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** The user every fixture was written for. */
export const EVAL_USER = {
  name: "Alex Morgan",
  addresses: ["alex.morgan@northwindlabs.co", "alex@morganadvisory.co"],
  timeZone: "UTC",
  vipSenders: [] as string[],
};

export function loadFixtures(dir = FIXTURES_DIR): EvalFixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const parsed = EvalFixture.safeParse(JSON.parse(readFileSync(dir + f, "utf8")));
      if (!parsed.success) throw new Error(`Fixture ${f} is invalid: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
      if (`${parsed.data.id}.json` !== f) throw new Error(`Fixture ${f} has id ${parsed.data.id}`);
      return parsed.data;
    });
}
