"use client";

import { formatListTime, formatRelative } from "@/lib/dates";
import { useNow } from "@/hooks/use-now";

/** Time that depends on "now". Renders nothing until the client clock is ready. */
export function ListTime({ iso, className }: { iso: string; className?: string }) {
  const now = useNow();
  return (
    <time dateTime={iso} className={className} suppressHydrationWarning>
      {now ? formatListTime(iso, now) : ""}
    </time>
  );
}

export function RelativeTime({ iso, className }: { iso: string; className?: string }) {
  const now = useNow();
  return (
    <time dateTime={iso} className={className}>
      {now ? formatRelative(iso) : ""}
    </time>
  );
}
