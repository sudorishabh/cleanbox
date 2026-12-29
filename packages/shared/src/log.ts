/** Keys whose values never reach a log line: mail content, secrets and addresses. */
export const LOG_REDACT_KEYS = [
  "authorization",
  "cookie",
  "password",
  "token",
  "accessToken",
  "refreshToken",
  "access_token",
  "refresh_token",
  "id_token",
  "subject",
  "preview",
  "snippet",
  "body",
  "text",
  "email",
] as const;

/**
 * The pino redact paths for those keys, at the top level and one level down, used by the API
 * and the worker. A second line of defence: log calls pass ids, counts and codes only, and
 * this catches an object logged by hand that carries mail content or a secret.
 */
export const LOG_REDACT_PATHS = LOG_REDACT_KEYS.flatMap((key) => [key, `*.${key}`]);
