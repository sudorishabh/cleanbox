import { CircleCheck, Hourglass, Inbox, Search, ShieldCheck, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/common/states";
import { STATUS_DEFAULTS, TYPE_DEFAULTS } from "@/lib/categories";
import { isEmptyFilter } from "@/lib/filters";
import type { ThreadFilter } from "@/lib/types";

const STATUS_COPY: Record<string, { icon: LucideIcon; title: string; description: string }> = {
  needs_reply: {
    icon: CircleCheck,
    title: "No one is waiting on you",
    description: "When someone asks you something, it will show up here.",
  },
  waiting: {
    icon: Hourglass,
    title: "Nothing outstanding",
    description: "Emails you send that expect an answer appear here until someone replies.",
  },
  follow_up_due: {
    icon: CircleCheck,
    title: "No follow-ups due",
    description: "If a reply is overdue, it moves here with a nudge ready to send.",
  },
  reminder: {
    icon: Inbox,
    title: "No reminders set",
    description: "Snooze an email with S and it comes back here at the time you choose.",
  },
  fyi: { icon: Inbox, title: "Nothing to skim", description: "Updates that need no action collect here." },
  done: { icon: CircleCheck, title: "Nothing marked done yet", description: "Press E on any email to mark it done." },
};

/** A friendly, specific empty state for whatever filter is active. */
export function InboxEmpty({ filter, onClear }: { filter: ThreadFilter; onClear: () => void }) {
  const clear = !isEmptyFilter(filter) ? (
    <Button variant="outline" size="sm" onClick={onClear}>
      Clear filters
    </Button>
  ) : undefined;

  if (filter.query || filter.from) {
    return (
      <EmptyState
        icon={Search}
        title="No emails match this search"
        description="Try fewer words, or remove a filter chip above."
        action={clear}
      />
    );
  }
  if (filter.types?.length === 1 && filter.types[0] === "spam") {
    return <EmptyState icon={ShieldCheck} title="No spam" description="Suspicious mail will be caught here." />;
  }
  const onlyStatus = filter.statuses?.length === 1 && Object.keys(filter).length === 1 ? filter.statuses[0] : null;
  if (onlyStatus && STATUS_COPY[onlyStatus]) {
    const copy = STATUS_COPY[onlyStatus];
    return <EmptyState icon={copy.icon} title={copy.title} description={copy.description} />;
  }
  if (isEmptyFilter(filter)) {
    return <EmptyState icon={CircleCheck} title="Inbox clear" description="Everything is handled. New mail will appear here." />;
  }
  const parts = [
    ...(filter.statuses ?? []).map((s) => STATUS_DEFAULTS[s].name),
    ...(filter.types ?? []).map((t) => TYPE_DEFAULTS[t].name),
  ];
  return (
    <EmptyState
      icon={Inbox}
      title={parts.length ? `No ${parts.join(" + ")} here` : "No emails match these filters"}
      description="Remove a filter to see more."
      action={clear}
    />
  );
}
