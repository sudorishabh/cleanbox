import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

/** An error whose message is safe to show the user. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Turns errors into `{error: {code, message, requestId}}`. Server errors get a generic
 * message, so internal details and provider payloads never reach the client.
 */
export function errorHandler(error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply) {
  const requestId = request.id;

  if (error instanceof HttpError) {
    return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message, requestId } });
  }
  if (error instanceof ZodError) {
    const fields = error.issues.map((i) => i.path.join(".") || "(root)");
    return reply.status(400).send({
      error: { code: "invalid_request", message: `Invalid fields: ${fields.join(", ")}`, requestId },
    });
  }
  const status = "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 500;
  if (status < 500) {
    const code = "code" in error && typeof error.code === "string" ? error.code.toLowerCase() : "bad_request";
    return reply.status(status).send({ error: { code, message: error.message, requestId } });
  }
  request.log.error({ err: error }, "request failed");
  return reply
    .status(500)
    .send({ error: { code: "internal", message: "Something went wrong. Try again.", requestId } });
}
