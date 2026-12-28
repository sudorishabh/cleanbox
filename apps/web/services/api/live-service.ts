import { API_URL } from "@/lib/env";
import type { LiveEvent, LiveService } from "../types";

const TYPES: LiveEvent["type"][] = ["threads.changed", "mailbox.updated", "notification.created"];

/**
 * Server-Sent Events from GET /v1/events. EventSource reconnects on its own and sends
 * Last-Event-ID, so the server replays what was missed while the connection was down.
 */
export const apiLiveService: LiveService = {
  subscribe(onEvent) {
    const source = new EventSource(`${API_URL}/v1/events`, { withCredentials: true });
    const handle = (e: MessageEvent<string>) => {
      try {
        onEvent(JSON.parse(e.data) as LiveEvent);
      } catch {
        // An event this version doesn't understand is skipped.
      }
    };
    for (const type of TYPES) source.addEventListener(type, handle);
    return () => source.close();
  },
};
