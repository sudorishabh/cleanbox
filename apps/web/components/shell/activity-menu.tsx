"use client";

import { useEffect } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { Bell, Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RelativeTime } from "@/components/common/time";
import { NOTIFICATION_COPY } from "@/lib/notification-copy";
import { cn } from "@/lib/utils";
import { useAccountStore } from "@/stores/account-store";
import { useActivityStore } from "@/stores/activity-store";

/** Send later messages waiting for their time, and notices such as a scheduled send that failed. */
export function ActivityMenu() {
  const notifications = useActivityStore((s) => s.notifications);
  const unreadCount = useActivityStore((s) => s.unreadCount);
  const scheduled = useActivityStore((s) => s.scheduled);
  const load = useActivityStore((s) => s.load);
  const markAllRead = useActivityStore((s) => s.markAllRead);
  const cancel = useActivityStore((s) => s.cancel);
  const accounts = useAccountStore((s) => s.accounts);

  useEffect(() => {
    void load().catch(() => {});
  }, [load]);

  async function cancelSend(id: string) {
    try {
      await cancel(id);
      toast.success("Send canceled", { description: "The message is still in your Drafts." });
    } catch (e) {
      toast.error("Couldn't cancel it", { description: e instanceof Error ? e.message : undefined });
      void load().catch(() => {});
    }
  }

  const label = unreadCount ? `Notifications, ${unreadCount} new` : "Notifications";

  return (
    <Popover onOpenChange={(open) => open && void markAllRead().catch(() => {})}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative text-muted-foreground" aria-label={label}>
          <Bell />
          {unreadCount > 0 && (
            <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive" aria-hidden />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        {scheduled.length > 0 && (
          <section aria-labelledby="scheduled-heading" className="border-b">
            <h2 id="scheduled-heading" className="px-4 pt-3 pb-1 text-sm font-medium">
              Scheduled to send
            </h2>
            <ul className="divide-y">
              {scheduled.map((s) => {
                const from = accounts.find((a) => a.id === s.accountId);
                return (
                  <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
                    <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">{format(new Date(s.sendAt), "EEE, MMM d 'at' h:mm a")}</p>
                      <p className="flex gap-3 text-xs text-muted-foreground">
                        <span className="truncate">{s.state === "sending" ? "Sending now" : `From ${from?.email ?? "a removed account"}`}</span>
                        {s.threadId && (
                          <Link href={`/inbox/${s.threadId}`} className="shrink-0 underline underline-offset-2">
                            Open conversation
                          </Link>
                        )}
                      </p>
                    </div>
                    {s.state === "scheduled" && (
                      <Button size="xs" variant="outline" onClick={() => void cancelSend(s.id)}>
                        Cancel send
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <section aria-labelledby="notices-heading">
          <h2 id="notices-heading" className="px-4 pt-3 pb-1 text-sm font-medium">
            Notifications
          </h2>
          {notifications.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted-foreground">
              Nothing needs you. If a scheduled message can&apos;t be sent, you&apos;ll hear about it here.
            </p>
          ) : (
            <ul className="max-h-80 divide-y overflow-y-auto">
              {notifications.map((n) => {
                const copy = NOTIFICATION_COPY[n.kind];
                return (
                  <li key={n.id} className={cn("px-4 py-2.5", !n.readAt && "bg-muted/50")}>
                    <p className="text-sm font-medium">{copy.title}</p>
                    <p className="text-xs text-muted-foreground">{copy.description}</p>
                    <p className="mt-1 flex gap-3 text-xs text-muted-foreground">
                      <RelativeTime iso={n.createdAt} />
                      {n.threadId && (
                        <Link href={`/inbox/${n.threadId}`} className="underline underline-offset-2">
                          Open conversation
                        </Link>
                      )}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </PopoverContent>
    </Popover>
  );
}
