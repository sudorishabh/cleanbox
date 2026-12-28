import { API_URL } from "@/lib/env";
import { ServiceError } from "../mock/simulate";

/** Set from GET /v1/me and sent on every mutation (§3 of the Phase 2 design). */
let csrfToken: string | null = null;

export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

export class UnauthenticatedError extends ServiceError {
  constructor() {
    super("Sign in to continue.");
    this.name = "UnauthenticatedError";
  }
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Calls the Clearbox API with the session cookie. Errors become ServiceError with the
 * API's user-safe message, so screens show them as they do mock errors.
 */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (MUTATING.has(method) && csrfToken) headers.set("x-csrf-token", csrfToken);

  let res: Response;
  try {
    res = await fetch(`${API_URL}/v1${path}`, { ...init, method, headers, credentials: "include" });
  } catch {
    throw new ServiceError("Can't reach Clearbox. Check your connection and try again.");
  }
  if (res.status === 401) throw new UnauthenticatedError();
  if (res.status === 204) return undefined as T;

  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok) throw new ServiceError(body?.error?.message ?? "Something went wrong. Try again.", res.status);
  return body as T;
}
