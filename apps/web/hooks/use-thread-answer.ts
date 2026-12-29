"use client";

import { useEffect, useRef, useState } from "react";
import type { Thread } from "@/lib/types";

interface Answer<T> {
  key: string;
  data?: T;
  error?: string;
}

/**
 * Loads an on-demand AI answer for a thread (a summary, smart replies) when `want` is true,
 * once per last message: a new message asks again, reopening the thread doesn't. The server
 * caches answers too, so this only saves round trips.
 */
export function useThreadAnswer<T>(thread: Thread, want: boolean, load: () => Promise<T>) {
  const key = `${thread.id}:${thread.messages.at(-1)?.id ?? ""}`;
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    if (!want) return;
    let live = true;
    loadRef.current().then(
      (data) => live && setAnswer({ key, data }),
      (e: unknown) => live && setAnswer({ key, error: e instanceof Error ? e.message : "Something went wrong. Try again." }),
    );
    return () => {
      live = false;
    };
  }, [want, key]);

  const current = answer?.key === key ? answer : null;
  return { loading: want && !current, data: current?.data, error: current?.error };
}
