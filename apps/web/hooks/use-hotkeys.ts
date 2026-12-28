"use client";

import { useEffect, useRef } from "react";

/** Return `false` to leave the key unhandled for other listeners. */
type Handler = (event: KeyboardEvent) => void | boolean;

/** True when the user is typing, so single-key shortcuts must stay quiet. */
export function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    target.closest("[role=dialog] [cmdk-input]") !== null
  );
}

/** True when a menu, dialog or popover is open and owns the keyboard. */
function overlayOpen() {
  return document.querySelector("[role=dialog][data-state=open], [role=menu][data-state=open]") !== null;
}

/**
 * Binds single keys ("j", "?", "enter", "escape") and modifier combos
 * ("mod+k" = Ctrl or Cmd). Single keys are ignored while typing or while an
 * overlay is open; modifier combos always fire. `capture` runs before
 * ordinary listeners, so app-wide sequences can claim a key first.
 */
export function useHotkeys(
  bindings: Record<string, Handler>,
  { enabled = true, capture = false }: { enabled?: boolean; capture?: boolean } = {},
) {
  const ref = useRef(bindings);
  useEffect(() => {
    ref.current = bindings;
  });

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const key = event.key.toLowerCase();
      const mod = event.ctrlKey || event.metaKey;
      if (mod) {
        const handler = ref.current[`mod+${key}`];
        if (handler && handler(event) !== false) event.preventDefault();
        return;
      }
      if (event.altKey || isTypingTarget(event.target) || overlayOpen()) return;
      const handler = ref.current[event.key === "?" ? "?" : key];
      if (handler && handler(event) !== false) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown, { capture });
    return () => window.removeEventListener("keydown", onKeyDown, { capture });
  }, [enabled, capture]);
}
