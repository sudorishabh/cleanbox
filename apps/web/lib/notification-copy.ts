import type { NotificationKind } from "@/services";

/** What each notice says. The server sends only the kind, never content. */
export const NOTIFICATION_COPY: Record<NotificationKind, { title: string; description: string }> = {
  send_later_failed: {
    title: "A scheduled message wasn't sent",
    description: "Sending failed after several tries. It's still in your Drafts, so you can send it from there.",
  },
  send_later_draft_missing: {
    title: "A scheduled message was canceled",
    description: "Its draft was deleted before the send time, so nothing was sent.",
  },
  follow_up_due: { title: "A follow-up is due", description: "No reply yet. Time to nudge?" },
  snooze_wake: { title: "A snoozed conversation is back", description: "It's back in your inbox." },
  meeting_change: { title: "A meeting changed", description: "Check the new details." },
  needs_reply: { title: "Someone is waiting on you", description: "A conversation needs your reply." },
};
