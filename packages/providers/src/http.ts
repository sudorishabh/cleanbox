import { ProviderError } from "./types";

/** Parses Retry-After (seconds or an HTTP date) into milliseconds. */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/** Google reports quota errors as 403 with one of these reasons. */
const RATE_LIMIT_REASONS = /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|RESOURCE_EXHAUSTED/;

/**
 * Fetches and maps failures onto ProviderError. The error message names the endpoint
 * and status only: provider error bodies are read for a reason code, never copied.
 */
export async function providerFetch(
  doFetch: typeof fetch,
  label: string,
  url: string,
  init: RequestInit = {},
  /** Calendar calls: a 403 means this call isn't allowed, not that mail access was revoked. */
  options: { forbiddenIsNotRevoked?: boolean } = {},
) {
  let res: Response;
  try {
    res = await doFetch(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ProviderError("transient", `${label}: network error`);
  }
  if (res.ok) return res;

  const body = await res.text().catch(() => "");
  const status = res.status;
  const wait = retryAfterMs(res.headers.get("retry-after"));
  if (status === 429 || (status === 403 && RATE_LIMIT_REASONS.test(body))) {
    throw new ProviderError("rate-limited", `${label}: ${status}`, wait);
  }
  if (status === 403 && options.forbiddenIsNotRevoked) throw new ProviderError("forbidden", `${label}: 403`);
  if (status === 401 || status === 403) throw new ProviderError("auth-revoked", `${label}: ${status}`);
  if (status === 410 || /syncStateNotFound/i.test(body)) throw new ProviderError("cursor-expired", `${label}: ${status}`);
  if (status === 404) throw new ProviderError("not-found", `${label}: 404`);
  if (status === 400 && /invalid_grant/.test(body)) throw new ProviderError("auth-revoked", `${label}: invalid_grant`);
  if (status >= 500) throw new ProviderError("transient", `${label}: ${status}`, wait);
  throw new ProviderError("invalid-request", `${label}: ${status}`);
}
