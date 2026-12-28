import {
  ACTION_STATUSES,
  EMAIL_TYPES,
  PRIORITY_LEVELS,
  type ActionStatus,
  type Counts,
  type EmailType,
  type PriorityLevel,
  type Thread,
  type ThreadFilter,
} from "@/lib/types";

/**
 * Pure filter logic shared by the mock service (to answer queries) and the
 * stores (to drop threads optimistically after an action).
 *
 * Default inbox rules: Spam stays hidden unless the filter asks for it. Done
 * stays hidden too, except when searching, which looks through all mail, or
 * when the filter asks for spam.
 */
export function matchesFilter(thread: Thread, filter: ThreadFilter): boolean {
  const { statuses, types } = filter;
  const searching = Boolean(filter.query || filter.from);

  const askedForSpam = types?.includes("spam") ?? false;
  if (thread.type === "spam" && !askedForSpam) return false;
  // Real spam is always done (it's out of the inbox), so asking for spam shows it anyway.
  if (thread.status === "done" && !statuses?.includes("done") && !searching && !askedForSpam) return false;

  if (filter.accountIds?.length && !filter.accountIds.includes(thread.accountId)) return false;
  if (statuses?.length && !statuses.includes(thread.status)) return false;
  if (types?.length && (!thread.type || !types.includes(thread.type))) return false;
  if (filter.priorities?.length && !filter.priorities.includes(thread.priority.level)) return false;
  if (filter.labelIds?.length && !filter.labelIds.some((id) => thread.labelIds.includes(id))) return false;
  if (filter.vipOnly && !thread.participants.some((p) => p.isVip)) return false;
  if (filter.unreadOnly && !thread.unread) return false;
  if (filter.hasAttachment && !thread.hasAttachments) return false;

  if (filter.dateRange) {
    const t = new Date(thread.lastMessageAt).getTime();
    if (filter.dateRange.from && t < new Date(filter.dateRange.from).getTime()) return false;
    if (filter.dateRange.to && t > new Date(filter.dateRange.to).getTime()) return false;
  }

  if (filter.from) {
    const needle = filter.from.toLowerCase();
    const senders = thread.messages.map((m) => `${m.from.name} ${m.from.email}`.toLowerCase());
    if (!senders.some((s) => s.includes(needle))) return false;
  }

  if (filter.query) {
    const terms = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
    const haystack = [
      thread.subject,
      thread.snippet,
      ...thread.participants.map((p) => `${p.name} ${p.email}`),
      ...thread.messages.map((m) => m.bodyText),
    ]
      .join(" ")
      .toLowerCase();
    if (!terms.every((term) => haystack.includes(term))) return false;
  }

  return true;
}

export function sortThreads(threads: Thread[]): Thread[] {
  return [...threads].sort(
    (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime(),
  );
}

function zeroRecord<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
}

/** Counts for the sidebar and dashboard. Spam only counts under the Spam type. */
export function computeCounts(threads: Thread[]): Counts {
  const counts: Counts = {
    total: 0,
    unread: 0,
    byStatus: zeroRecord(ACTION_STATUSES),
    byType: zeroRecord(EMAIL_TYPES),
    byLabel: {},
    byAccount: {},
    vip: 0,
  };
  for (const t of threads) {
    if (t.type === "spam") {
      counts.byType.spam += 1;
      continue;
    }
    counts.byStatus[t.status] += 1;
    if (t.status === "done") continue;
    counts.total += 1;
    if (t.unread) counts.unread += 1;
    if (t.type) counts.byType[t.type] += 1;
    for (const id of t.labelIds) counts.byLabel[id] = (counts.byLabel[id] ?? 0) + 1;
    counts.byAccount[t.accountId] = (counts.byAccount[t.accountId] ?? 0) + 1;
    if (t.participants.some((p) => p.isVip)) counts.vip += 1;
  }
  return counts;
}

// ---------- URL <-> filter ----------

const LIST_KEYS = {
  account: "accountIds",
  status: "statuses",
  type: "types",
  priority: "priorities",
  label: "labelIds",
} as const;

function pick<T extends string>(values: string[], allowed: readonly T[]): T[] {
  return values.filter((v): v is T => (allowed as readonly string[]).includes(v));
}

/** Reads a filter from URL search params, e.g. ?status=needs_reply&type=meeting. */
export function filterFromSearchParams(params: URLSearchParams): ThreadFilter {
  const list = (key: string) => params.get(key)?.split(",").filter(Boolean) ?? [];
  const filter: ThreadFilter = {};
  const accounts = list("account");
  if (accounts.length) filter.accountIds = accounts;
  const statuses = pick<ActionStatus>(list("status"), ACTION_STATUSES);
  if (statuses.length) filter.statuses = statuses;
  const types = pick<EmailType>(list("type"), EMAIL_TYPES);
  if (types.length) filter.types = types;
  const priorities = pick<PriorityLevel>(list("priority"), PRIORITY_LEVELS);
  if (priorities.length) filter.priorities = priorities;
  const labels = list("label");
  if (labels.length) filter.labelIds = labels;
  if (params.get("vip") === "1") filter.vipOnly = true;
  if (params.get("unread") === "1") filter.unreadOnly = true;
  if (params.get("attachment") === "1") filter.hasAttachment = true;
  const from = params.get("from");
  if (from) filter.from = from;
  const q = params.get("q");
  if (q) filter.query = q;
  const after = params.get("after");
  const before = params.get("before");
  if (after || before) filter.dateRange = { from: after ?? undefined, to: before ?? undefined };
  return filter;
}

export function filterToSearchParams(filter: ThreadFilter): URLSearchParams {
  const params = new URLSearchParams();
  for (const [param, key] of Object.entries(LIST_KEYS)) {
    const values = filter[key];
    if (values?.length) params.set(param, values.join(","));
  }
  if (filter.vipOnly) params.set("vip", "1");
  if (filter.unreadOnly) params.set("unread", "1");
  if (filter.hasAttachment) params.set("attachment", "1");
  if (filter.from) params.set("from", filter.from);
  if (filter.query) params.set("q", filter.query);
  if (filter.dateRange?.from) params.set("after", filter.dateRange.from);
  if (filter.dateRange?.to) params.set("before", filter.dateRange.to);
  return params;
}

export function isEmptyFilter(filter: ThreadFilter): boolean {
  return filterToSearchParams(filter).toString() === "";
}

/** Toggles one value in a list field, returning a new filter. */
export function toggleInFilter<K extends keyof typeof LIST_KEYS>(
  filter: ThreadFilter,
  param: K,
  value: string,
): ThreadFilter {
  const key = LIST_KEYS[param];
  const current = (filter[key] ?? []) as string[];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  return { ...filter, [key]: next.length ? next : undefined };
}
