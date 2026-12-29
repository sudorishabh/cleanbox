import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { ClassifyThreadInput } from "../src/classify/input";

const Person = z.object({ name: z.string().optional(), email: z.string() });
const iso = z.iso.datetime({ offset: true });

/**
 * One fictional thread for the summary eval (design §10): 3 to 7 messages, and the 3 to 5
 * facts a good summary must contain. Each fact lists short spellings, any one of which
 * counts (case-insensitive); for a plan that changed, they match only the final value.
 */
export const SummaryFixture = z.object({
  id: z.string().regex(/^s-[a-z0-9-]+$/),
  account: z.enum(["work", "consulting"]),
  now: iso,
  subject: z.string(),
  messages: z
    .array(z.object({ from: Person, to: z.array(Person), cc: z.array(Person), sentAt: iso, fromMe: z.boolean(), text: z.string().min(1) }))
    .min(3)
    .max(7),
  key_facts: z
    .array(z.object({ fact: z.string().min(1), any_of: z.array(z.string().min(1)).min(1).max(4) }))
    .min(3)
    .max(5),
});
export type SummaryFixture = z.infer<typeof SummaryFixture>;

export const SUMMARY_FIXTURES_DIR = fileURLToPath(new URL("./summary-fixtures/", import.meta.url));

export function loadSummaryFixtures(dir = SUMMARY_FIXTURES_DIR): SummaryFixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const parsed = SummaryFixture.safeParse(JSON.parse(readFileSync(dir + f, "utf8")));
      if (!parsed.success) throw new Error(`Summary fixture ${f} is invalid: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
      if (`${parsed.data.id}.json` !== f) throw new Error(`Summary fixture ${f} has id ${parsed.data.id}`);
      return parsed.data;
    });
}

/** The thread as the summarizer sees it. */
export function threadOf(f: SummaryFixture): ClassifyThreadInput {
  return {
    subject: f.subject,
    messages: f.messages.map((m) => ({ ...m, sentAt: new Date(m.sentAt), listUnsubscribe: false, hasCalendarPart: false })),
  };
}
