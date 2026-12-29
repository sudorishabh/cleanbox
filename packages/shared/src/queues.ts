/**
 * BullMQ queue names (§1 of docs/PHASE2_DESIGN.md). Job payloads carry ids only,
 * never email content, subjects or tokens.
 */
export const QUEUES = {
  sync: "sync",
  classify: "classify",
  providerActions: "provider-actions",
  send: "send",
  timers: "timers",
  /** Reads calendar invitations found by sync into meetings. */
  calendar: "calendar",
  /** Builds a user's data export. */
  export: "export",
  maintenance: "maintenance",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const MAINTENANCE_JOBS = {
  purgeExpiredSessions: "purge-expired-sessions",
  /** Every minute: reads each mailbox's changes, and re-queues overdue Send later jobs. */
  pollMailboxes: "poll-mailboxes",
  /** Daily, only with GOOGLE_PUBSUB_TOPIC set: renews Gmail push watches. */
  renewWatches: "renew-watches",
  /** Daily: deletes briefings older than a week (design §3). */
  purgeAiData: "purge-ai-data",
} as const;

export const TIMER_JOBS = {
  /**
   * Every 30 seconds: ends snoozes, makes follow-ups due and re-checks waits. Timers live in
   * the database, so one sweep after a restart catches up on everything that came due.
   */
  fireDueTimers: "fire-due-timers",
} as const;
