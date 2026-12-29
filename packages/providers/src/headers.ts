import type { ProviderMessageMeta } from "./types";

/** Raw message headers, as Gmail parts and Graph internetMessageHeaders both give them. */
export type Headers = readonly { name: string; value: string }[] | undefined;

export const header = (headers: Headers, name: string) =>
  headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value?.trim() || undefined;

/** "<id@host>" to "id@host". */
export const stripAngles = (id: string | undefined) => id?.replace(/^<|>$/g, "") || undefined;

/** The https and mailto targets of List-Unsubscribe, and whether one click (RFC 8058) is offered. */
export function listUnsubscribe(headers: Headers): ProviderMessageMeta["listUnsubscribe"] {
  const value = header(headers, "List-Unsubscribe");
  if (!value) return undefined;
  const targets = [...value.matchAll(/<([^>]+)>/g)].map((m) => m[1]!.trim());
  const url = targets.find((t) => /^https:\/\//i.test(t));
  const mailto = targets.find((t) => /^mailto:/i.test(t));
  if (!url && !mailto) return undefined;
  const oneClick = /List-Unsubscribe=One-Click/i.test(header(headers, "List-Unsubscribe-Post") ?? "");
  return { url, mailto, oneClick: oneClick && Boolean(url) };
}

/** Auto-Submitted, Precedence: bulk/list/junk or an auto-reply header. */
export function isAutomated(headers: Headers): boolean {
  const autoSubmitted = header(headers, "Auto-Submitted")?.toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  const precedence = header(headers, "Precedence")?.toLowerCase();
  if (precedence && ["bulk", "list", "junk", "auto_reply"].includes(precedence)) return true;
  return Boolean(header(headers, "X-Autoreply") || header(headers, "X-Autorespond"));
}
