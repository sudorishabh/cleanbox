"use client";

import { formatDistanceToNowStrict } from "date-fns";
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

/** Elapsed time without a suffix: "7 days". */
export function TimeSince({ iso, className }: { iso: string; className?: string }) {
  const now = useNow();
  return (
    <time dateTime={iso} className={className}>
      {now ? formatDistanceToNowStrict(new Date(iso)) : ""}
    </time>
  );
}
