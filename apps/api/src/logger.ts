import type { FastifyServerOptions } from "fastify";

/**
 * Request logs carry only the method, the route pattern (never the raw URL, whose query
 * can hold OAuth codes or search text), the status code and the request id.
 * Headers, bodies, cookies and query strings are never logged.
 */
export function loggerOptions(level: string, pretty: boolean): FastifyServerOptions["logger"] {
  return {
    level,
    ...(pretty ? { transport: { target: "pino-pretty", options: { singleLine: true } } } : {}),
    serializers: {
      req: (req: { method?: string; routeOptions?: { url?: string } }) => ({
        method: req.method,
        route: req.routeOptions?.url ?? "unmatched",
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      err: (err: Error & { code?: string; statusCode?: number }) => ({
        type: err.name,
        code: err.code,
        statusCode: err.statusCode,
        // Messages can quote input (a subject, a token in a URL), so only the code and the
        // stack frames are logged. The stack lines show code locations only.
        message: "[omitted]",
        stack: err.stack?.split("\n").slice(1).join("\n") ?? "",
      }),
    },
    // A second line of defence if someone logs an object by hand.
    redact: {
      paths: [
        "*.authorization",
        "*.cookie",
        "*.password",
        "*.token",
        "*.accessToken",
        "*.refreshToken",
        "*.access_token",
        "*.refresh_token",
        "*.id_token",
        "*.subject",
        "*.preview",
        "*.body",
        "*.email",
      ],
      censor: "[redacted]",
    },
  };
}
