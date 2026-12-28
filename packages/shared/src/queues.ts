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
  maintenance: "maintenance",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const MAINTENANCE_JOBS = {
  purgeExpiredSessions: "purge-expired-sessions",
} as const;
