"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ErrorBanner } from "@/components/common/states";
import { useAccountStore } from "@/stores/account-store";
import { useInboxStore } from "@/stores/inbox-store";

/** One banner per disconnected account, with a one-click reconnect. */
export function AccountBanner() {
  const accounts = useAccountStore((s) => s.accounts);
  const reconnect = useAccountStore((s) => s.reconnect);
  const refreshCounts = useInboxStore((s) => s.refreshCounts);
  const [busyId, setBusyId] = useState<string | null>(null);

  const broken = accounts.filter((a) => a.syncState === "disconnected" || a.syncState === "error");
  if (!broken.length) return null;

  return (
    <div className="space-y-2 border-b px-4 py-3">
      {broken.map((a) => (
        <ErrorBanner
          key={a.id}
          title={`${a.displayName} (${a.email}) stopped syncing`}
          message={a.errorMessage ?? "Reconnect the account to keep its email up to date."}
          actionLabel="Reconnect"
          busy={busyId === a.id}
          onAction={async () => {
            setBusyId(a.id);
            try {
              if ((await reconnect(a.id, "/settings")) === "redirecting") return;
              await refreshCounts();
              toast.success(`${a.displayName} reconnected`, { description: "New mail will sync again." });
            } catch (e) {
              toast.error("Couldn't reconnect", { description: e instanceof Error ? e.message : undefined });
            }
            setBusyId(null);
          }}
        />
      ))}
    </div>
  );
}
