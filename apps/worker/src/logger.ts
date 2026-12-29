import { LOG_REDACT_PATHS } from "@clearbox/shared";
import pino, { type DestinationStream } from "pino";

/**
 * The worker's logger. Log calls pass ids, counts, durations and error types only (§7);
 * redaction catches mail content or a secret logged by hand, and an error keeps its type,
 * code and stack frames but never its message, which can quote input.
 */
export function createLogger(level: string, stream?: DestinationStream) {
  return pino(
    {
      level,
      base: { service: "worker" },
      serializers: {
        err: (err: Error & { code?: string }) => ({
          type: err.name,
          code: err.code,
          message: "[omitted]",
          stack: err.stack?.split("\n").slice(1).join("\n") ?? "",
        }),
      },
      redact: { paths: LOG_REDACT_PATHS, censor: "[redacted]" },
    },
    stream,
  );
}
