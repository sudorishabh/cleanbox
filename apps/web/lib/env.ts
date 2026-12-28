/**
 * Build-time switches. NEXT_PUBLIC_ values are inlined by `next build`, so each
 * build is either the mock demo or the real app.
 */

/** Mock mode is the default, so the demo keeps working without the API running. */
export const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK !== "false";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
