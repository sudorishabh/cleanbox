"use client";

import { useRef } from "react";
import { useRouter } from "next/navigation";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { useUiStore } from "@/stores/ui-store";

const GO_TO: Record<string, string> = {
  d: "/dashboard",
  i: "/inbox",
  f: "/follow-ups",
  c: "/calendar",
  s: "/settings",
};

/** App-wide shortcuts: palette, help, compose and "g then x" navigation. */
export function GlobalHotkeys() {
  const router = useRouter();
  const pendingG = useRef(0);
  const { setCommandOpen, setShortcutsOpen, openComposer } = useUiStore.getState();

  /** True (and consumes the g) if this key completes a "g x" sequence. */
  const goTo = (key: string) => {
    if (Date.now() - pendingG.current > 1000) return false;
    pendingG.current = 0;
    router.push(GO_TO[key]);
    return true;
  };

  useHotkeys({
    "mod+k": () => setCommandOpen(!useUiStore.getState().commandOpen),
    "/": () => setCommandOpen(true),
    "?": () => setShortcutsOpen(true),
    g: () => {
      pendingG.current = Date.now();
    },
    c: () => {
      if (!goTo("c")) openComposer({ mode: "new" });
    },
    d: () => goTo("d"),
    i: () => goTo("i"),
    f: () => goTo("f"),
    // Only claims "s" right after "g"; otherwise the inbox's snooze handles it.
    s: () => goTo("s"),
  }, { capture: true });

  return null;
}
