"use client";

import { useEffect, useState } from "react";
import { AlertCircle, Check, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AccountDot } from "@/components/common/account-dot";
import { RelativeTime } from "@/components/common/time";
import { accountService, SAMPLE_MAIL } from "@/services";
import { useAccountStore } from "@/stores/account-store";
import { useInboxStore } from "@/stores/inbox-store";
import { cn } from "@/lib/utils";

/** Shows overall sync health; opens a per-account breakdown with "Sync now". */
export function SyncIndicator() {
  const accounts = useAccountStore((s) => s.accounts);
  const upsert = useAccountStore((s) => s.upsert);
  const reconnect = useAccountStore((s) => s.reconnect);
  const refreshCounts = useInboxStore((s) => s.refreshCounts);
  const load = useAccountStore((s) => s.load);
  const [syncing, setSyncing] = useState(false);

  // A sync running in the background (the first one, or Sync now elsewhere): follow it, fill the
  // inbox as mail arrives, and refresh once it's done.
  const syncingIds = accounts.filter((a) => a.syncState === "syncing").map((a) => a.id).join(",");
  useEffect(() => {
    if (SAMPLE_MAIL || !syncingIds) return;
    const timer = setInterval(async () => {
      const next = await load().catch(() => null);
      if (!next) return;
      const inbox = useInboxStore.getState();
      // Only the first page is refreshed, so a list someone scrolled through doesn't jump.
      if (inbox.threads.length <= 50) void inbox.loadThreads(inbox.filter, { silent: true });
      void inbox.refreshCounts();
    }, 3000);
    return () => clearInterval(timer);
  }, [syncingIds, load]);

  const broken = accounts.filter((a) => a.syncState === "disconnected" || a.syncState === "error");
  const busy = syncing || accounts.some((a) => a.syncState === "syncing");
  const label = broken.length ? "Sync problem" : busy ? "Syncing…" : "Up to date";

  async function syncNow() {
    setSyncing(true);
    const healthy = accounts.filter((a) => a.syncState === "synced");
    healthy.forEach((a) => upsert({ ...a, syncState: "syncing" }));
    const results = await Promise.all(healthy.map((a) => accountService.sync(a.id)));
    results.forEach(upsert);
    await refreshCounts();
    setSyncing(false);
    toast.success("Synced", { description: "Your inboxes are up to date." });
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" aria-label={`Sync status: ${label}`}>
          {broken.length ? (
            <AlertCircle className="text-destructive" />
          ) : busy ? (
            <RefreshCw className="animate-spin" />
          ) : (
            <Check className="text-emerald-600 dark:text-emerald-400" />
          )}
          <span className="hidden lg:inline">{label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b px-4 py-3">
          <p className="text-sm font-medium">Connected accounts</p>
        </div>
        <ul className="divide-y">
          {accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-4 py-3">
              <AccountDot account={a} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{a.email}</p>
                <p
                  className={cn(
                    "text-xs text-muted-foreground",
                    (a.syncState === "disconnected" || a.syncState === "error") && "text-destructive",
                  )}
                >
                  {a.syncState === "syncing" && "Syncing…"}
                  {a.syncState === "synced" && a.lastSyncedAt && (
                    <>
                      Synced <RelativeTime iso={a.lastSyncedAt} />
                    </>
                  )}
                  {(a.syncState === "disconnected" || a.syncState === "error") && "Disconnected"}
                </p>
              </div>
              {(a.syncState === "disconnected" || a.syncState === "error") && (
                <Button size="xs" variant="outline" onClick={() => void reconnect(a.id, "/settings").catch(() => {})}>
                  Reconnect
                </Button>
              )}
            </li>
          ))}
        </ul>
        <div className="border-t p-2">
          <Button variant="ghost" size="sm" className="w-full" onClick={syncNow} disabled={busy}>
            <RefreshCw className={cn(busy && "animate-spin")} />
            {busy ? "Syncing…" : "Sync now"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
