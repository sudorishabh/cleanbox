import { CLASSIFIED_TYPES, detectStatus, type ClassificationOutput, type ClassifiedType } from "@clearbox/shared";
import type { PromptVariant } from "../src/classify/prompt";
import type { LlmUsage } from "../src/provider";
import type { EvalFixture } from "./fixtures";

/** One fixture run once. Holds labels and numbers only, never email text. */
export interface FixtureResult {
  id: string;
  variant: PromptVariant;
  /** "answered", or why there's no usable answer. */
  outcome: "answered" | "refusal" | "incomplete" | "invalid_output" | `error:${string}`;
  predicted?: ClassificationOutput;
  usage?: LlmUsage;
  latencyMs?: number;
  /** Null when the model has no price in AI_PRICES_JSON. */
  costUsd?: number | null;
}

const NO_ANSWER = "no_answer";
type Column = ClassifiedType | typeof NO_ANSWER;

const STOP = new Set(
  "a an the to of for and or in on at by with from your you my our this that it is be are was will can could would please".split(" "),
);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );

/** An expected action item is covered when one predicted item shares at least half of its meaning words. */
export function actionItemCovered(expected: string, predicted: string[]): boolean {
  const want = words(expected);
  if (want.size === 0) return true;
  return predicted.some((p) => {
    const have = words(p);
    let shared = 0;
    for (const w of want) if (have.has(w)) shared++;
    return shared / want.size >= 0.5;
  });
}

/** The status the app would show for this answer, with the thread untouched by the user. */
export function statusFor(fixture: EvalFixture, expectation: ClassificationOutput["response_expectation"]) {
  const last = fixture.messages[fixture.messages.length - 1]!;
  return detectStatus({
    inInbox: true,
    doneAt: null,
    providerSpam: false,
    snoozedUntil: null,
    now: new Date(fixture.now),
    lastMessageFromMe: last.fromMe,
    lastMessageAt: new Date(last.sentAt),
    responseExpectation: expectation,
    followUpDays: 3,
    followUpDueAt: fixture.followUpDueAt ? new Date(fixture.followUpDueAt) : null,
  });
}

const sameMinute = (a: string, b: string) => Math.floor(Date.parse(a) / 60_000) === Math.floor(Date.parse(b) / 60_000);

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

const ratio = (n: number, d: number) => (d === 0 ? null : n / d);

export interface Metrics {
  fixtures: number;
  answered: number;
  /** Type and response expectation both right: what decides where a thread lands. */
  accuracy: number | null;
  typeAccuracy: number | null;
  confusion: Record<ClassifiedType, Record<Column, number>>;
  perType: Record<ClassifiedType, { support: number; precision: number | null; recall: number | null }>;
  expectationAccuracy: number | null;
  statusAccuracy: { correct: number; of: number; rate: number | null };
  priorityAgreement: { correct: number; of: number; rate: number | null };
  actionItems: { covered: number; of: number; recall: number | null; extra: number };
  meetings: { start: number; end: number; endOf: number; change: number; changeOf: number; of: number };
  unsure: { threshold: number; rate: number | null; accuracyWhenSure: number | null };
  thresholds: { threshold: number; unsureRate: number | null; accuracyWhenSure: number | null }[];
  latencyMs: { p50: number | null; p95: number | null; max: number | null };
  tokens: { input: number; cached: number; output: number; reasoning: number; cachedShare: number | null };
  cost: { totalUsd: number | null; perEmailUsd: number | null };
  failures: Record<string, number>;
}

/** Scores one variant's results against the labels (design §10). */
export function score(fixtures: EvalFixture[], results: FixtureResult[], unsureThreshold: number): Metrics {
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const rows = results.map((r) => ({ r, f: byId.get(r.id)! })).filter((x) => x.f);
  const answered = rows.filter((x) => x.r.predicted);

  const confusion = Object.fromEntries(
    CLASSIFIED_TYPES.map((t) => [t, Object.fromEntries([...CLASSIFIED_TYPES, NO_ANSWER].map((c) => [c, 0]))]),
  ) as Metrics["confusion"];
  for (const { r, f } of rows) confusion[f.expected.type][(r.predicted?.type ?? NO_ANSWER) as Column]++;

  const perType = Object.fromEntries(
    CLASSIFIED_TYPES.map((t) => {
      const truePos = confusion[t][t];
      const support = rows.filter((x) => x.f.expected.type === t).length;
      const predicted = rows.filter((x) => x.r.predicted?.type === t).length;
      return [t, { support, precision: ratio(truePos, predicted), recall: ratio(truePos, support) }];
    }),
  ) as Metrics["perType"];

  const right = (x: (typeof rows)[number]) =>
    x.r.predicted?.type === x.f.expected.type && x.r.predicted.response_expectation === x.f.expected.response_expectation;

  const withStatus = rows.filter((x) => x.f.expected.status !== null);
  const statusCorrect = withStatus.filter(
    (x) => x.r.predicted && statusFor(x.f, x.r.predicted.response_expectation) === x.f.expected.status,
  ).length;

  const withPriority = rows.filter((x) => x.f.expected.priority !== null);
  const priorityCorrect = withPriority.filter((x) => x.r.predicted?.priority.level === x.f.expected.priority).length;

  let covered = 0;
  let wanted = 0;
  let extra = 0;
  for (const { r, f } of rows) {
    const got = r.predicted?.action_items.map((a) => a.text) ?? [];
    wanted += f.expected.action_items.length;
    const hits = f.expected.action_items.filter((e) => actionItemCovered(e, got)).length;
    covered += hits;
    extra += Math.max(0, got.length - f.expected.action_items.length);
  }

  const meetings = { start: 0, end: 0, endOf: 0, change: 0, changeOf: 0, of: 0 };
  for (const { r, f } of rows) {
    const want = f.expected.meeting;
    if (!want) continue;
    meetings.of++;
    const got = r.predicted?.meeting;
    if (got && sameMinute(got.start, want.start)) meetings.start++;
    if (want.end) {
      meetings.endOf++;
      if (got && sameMinute(got.end, want.end)) meetings.end++;
    }
    if (want.change) {
      meetings.changeOf++;
      if (got?.change === want.change) meetings.change++;
    }
  }

  const sureAt = (t: number) => rows.filter((x) => x.r.predicted && x.r.predicted.confidence >= t);
  const thresholds = [0.5, 0.6, 0.7, 0.8].map((t) => {
    const sure = sureAt(t);
    return { threshold: t, unsureRate: ratio(rows.length - sure.length, rows.length), accuracyWhenSure: ratio(sure.filter(right).length, sure.length) };
  });
  const sure = sureAt(unsureThreshold);

  const latencies = rows.flatMap((x) => (x.r.latencyMs === undefined ? [] : [x.r.latencyMs])).sort((a, b) => a - b);
  const tokens = { input: 0, cached: 0, output: 0, reasoning: 0, cachedShare: null as number | null };
  for (const { r } of rows) {
    if (!r.usage) continue;
    tokens.input += r.usage.inputTokens;
    tokens.cached += r.usage.cachedTokens;
    tokens.output += r.usage.outputTokens;
    tokens.reasoning += r.usage.reasoningTokens;
  }
  tokens.cachedShare = ratio(tokens.cached, tokens.input);
  const billed = rows.filter((x) => x.r.usage);
  const priced = billed.every((x) => typeof x.r.costUsd === "number");
  const totalUsd = priced ? billed.reduce((s, x) => s + (x.r.costUsd as number), 0) : null;

  const failures: Record<string, number> = {};
  for (const { r } of rows) if (r.outcome !== "answered") failures[r.outcome] = (failures[r.outcome] ?? 0) + 1;

  return {
    fixtures: rows.length,
    answered: answered.length,
    accuracy: ratio(rows.filter(right).length, rows.length),
    typeAccuracy: ratio(rows.filter((x) => x.r.predicted?.type === x.f.expected.type).length, rows.length),
    confusion,
    perType,
    expectationAccuracy: ratio(rows.filter((x) => x.r.predicted?.response_expectation === x.f.expected.response_expectation).length, rows.length),
    statusAccuracy: { correct: statusCorrect, of: withStatus.length, rate: ratio(statusCorrect, withStatus.length) },
    priorityAgreement: { correct: priorityCorrect, of: withPriority.length, rate: ratio(priorityCorrect, withPriority.length) },
    actionItems: { covered, of: wanted, recall: ratio(covered, wanted), extra },
    meetings,
    unsure: { threshold: unsureThreshold, rate: ratio(rows.length - sure.length, rows.length), accuracyWhenSure: ratio(sure.filter(right).length, sure.length) },
    thresholds,
    latencyMs: { p50: percentile(latencies, 50), p95: percentile(latencies, 95), max: latencies.at(-1) ?? null },
    tokens,
    cost: { totalUsd, perEmailUsd: totalUsd === null ? null : ratio(totalUsd, billed.length) },
    failures,
  };
}
