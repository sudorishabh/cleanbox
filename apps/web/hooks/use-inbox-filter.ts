"use client";

import { useCallback, useMemo } from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { filterFromSearchParams, filterToSearchParams } from "@/lib/filters";
import type { ThreadFilter } from "@/lib/types";

/** Filters live in the URL so every view is linkable and survives reloads. */
export function useInboxFilter() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const params = useParams<{ threadId?: string }>();
  const query = searchParams.toString();

  const filter = useMemo(() => filterFromSearchParams(new URLSearchParams(query)), [query]);

  /** Replaces the filter. Closes the open thread, since it may no longer match. */
  const setFilter = useCallback(
    (next: ThreadFilter) => {
      const qs = filterToSearchParams(next).toString();
      router.push(`/inbox${qs ? `?${qs}` : ""}`);
    },
    [router],
  );

  /** Link to a thread that keeps the current filters. */
  const threadHref = useCallback((id: string) => `/inbox/${id}${query ? `?${query}` : ""}`, [query]);
  const listHref = `/inbox${query ? `?${query}` : ""}`;

  return { filter, setFilter, threadHref, listHref, query, threadId: params.threadId ?? null, pathname };
}
