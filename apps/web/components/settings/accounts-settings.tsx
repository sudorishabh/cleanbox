"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FlaskConical, MoreHorizontal, Plus, RefreshCw, Trash2, Unplug } from "lucide-react";
import { toast } from "sonner";
import { ProviderMark } from "@/components/common/account-dot";
import { RelativeTime } from "@/components/common/time";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ACCOUNT_COLOR_CLASSES } from "@/lib/categories";
import { connectErrorMessage } from "@/lib/connect-errors";
import type { Account, AccountColor } from "@/lib/types";
import { cn } from "@/lib/utils";
import { accountService, devTools, SAMPLE_MAIL } from "@/services";
import { useAccountStore } from "@/stores/account-store";
import { useInboxStore } from "@/stores/inbox-store";
import { SettingsSection, panel } from "./settings-section";

const COLORS = Object.keys(ACCOUNT_COLOR_CLASSES) as AccountColor[];
const providerName = (a: Account) => (a.provider === "gmail" ? "Gmail" : "Outlook");

/** Swatches as a radio group, so arrow keys move between colors. */
export function AccountColorPicker({
  value,
  onChange,
  label,
}: {
  value: AccountColor;
  onChange(color: AccountColor): void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-1.5">
      {COLORS.map((c) => {
        const checked = c === value;
        return (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={ACCOUNT_COLOR_CLASSES[c].label}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(c)}
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              const next = COLORS[(COLORS.indexOf(value) + step + COLORS.length) % COLORS.length];
              onChange(next);
              (e.currentTarget.parentElement?.querySelector(`[aria-label="${ACCOUNT_COLOR_CLASSES[next].label}"]`) as HTMLElement | null)?.focus();
            }}
            className={cn(
              "size-6 rounded-full ring-offset-2 ring-offset-background transition-shadow",
              ACCOUNT_COLOR_CLASSES[c].dot,
              checked ? "ring-2 ring-foreground" : "hover:ring-2 hover:ring-border",
            )}
          />
        );
      })}
    </div>
  );
}

function SyncStatus({ account, progress }: { account: Account; progress?: string }) {
  if (progress || account.syncState === "syncing") {
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <RefreshCw aria-hidden className="size-3 animate-spin" /> {progress ?? "Syncing…"}
      </span>
    );
  }
  if (account.syncState === "disconnected" || account.syncState === "error") {
    return <span className="font-medium text-destructive">Disconnected</span>;
  }
  // Synced, with the first sync's backlog still being sorted by AI.
  if (account.syncProgress) {
    return <span className="text-muted-foreground">{account.syncProgress.label}</span>;
  }
  return (
    <span className="text-muted-foreground">
      Synced {account.lastSyncedAt ? <RelativeTime iso={account.lastSyncedAt} /> : "just now"}
    </span>
  );
}

/** Reads the result a reconnect put in the URL (`?mailbox=` or `?connect_error=`), once, then removes it. */
function useReconnectResult() {
  const load = useAccountStore((s) => s.load);
  const upsert = useAccountStore((s) => s.upsert);
  useEffect(() => {
    const url = new URL(window.location.href);
    const mailbox = url.searchParams.get("mailbox");
    const error = url.searchParams.get("connect_error");
    if (!mailbox && !error) return;
    url.searchParams.delete("mailbox");
    url.searchParams.delete("connect_error");
    url.hash = "accounts";
    window.history.replaceState(null, "", url);
    if (error) {
      toast.error("Account not reconnected", { description: connectErrorMessage(error) });
      return;
    }
    void load().then(async (accounts) => {
      const account = accounts.find((a) => a.id === mailbox);
      if (!account) return;
      toast.success(`${account.displayName} reconnected`, { description: "New mail will sync again." });
      upsert(await accountService.watchSync(account.id));
    });
  }, [load, upsert]);
}

function AccountRow({ account, onRemove }: { account: Account; onRemove(a: Account): void }) {
  const upsert = useAccountStore((s) => s.upsert);
  const reconnect = useAccountStore((s) => s.reconnect);
  const [name, setName] = useState(account.displayName);
  const [progress, setProgress] = useState<string>();
  const disconnected = account.syncState === "disconnected" || account.syncState === "error";

  async function save(patch: { color?: AccountColor; displayName?: string }) {
    upsert({ ...account, ...patch });
    upsert(await accountService.update(account.id, patch));
  }

  async function syncNow() {
    setProgress("Starting…");
    upsert(await accountService.sync(account.id, (p) => setProgress(p.label)));
    setProgress(undefined);
    toast.success(`${account.displayName} is up to date`);
  }

  async function signOut() {
    upsert(await devTools.simulateDisconnect(account.id));
    toast(`${account.displayName} was signed out`, { description: "This is what users see when a provider revokes access." });
  }

  return (
    <li className="space-y-4 p-4">
      <div className="flex items-start gap-3">
        <ProviderMark provider={account.provider} className="mt-0.5 size-8 rounded-lg text-sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{account.email}</p>
          <p className="text-xs">
            {providerName(account)} · <SyncStatus account={account} progress={progress} />
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {disconnected ? (
            <Button
              size="sm"
              onClick={() =>
                void reconnect(account.id, "/settings").then(
                  (r) => r === "reconnected" && toast.success(`${account.displayName} reconnected`),
                  (e: Error) => toast.error("Couldn't reconnect", { description: e.message }),
                )
              }
            >
              <RefreshCw /> Reconnect
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={syncNow} disabled={!!progress || account.syncState === "syncing"}>
              <RefreshCw /> Sync now
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`More for ${account.displayName}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onSelect={() => onRemove(account)}>
                <Trash2 /> Remove account
              </DropdownMenuItem>
              {SAMPLE_MAIL && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                    <FlaskConical className="size-3" /> Demo only
                  </DropdownMenuLabel>
                  <DropdownMenuItem onSelect={signOut} disabled={disconnected}>
                    <Unplug /> Simulate sign-out
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {disconnected && account.errorMessage && (
        <p role="alert" className="rounded-md bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {account.errorMessage}
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2 sm:pl-11">
        <div className="space-y-1.5">
          <label htmlFor={`name-${account.id}`} className="text-xs font-medium text-muted-foreground">
            Name in Clearbox
          </label>
          <Input
            id={`name-${account.id}`}
            value={name}
            maxLength={24}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              const trimmed = name.trim();
              if (!trimmed) setName(account.displayName);
              else if (trimmed !== account.displayName) void save({ displayName: trimmed });
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </div>
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">Color</span>
          <div className="flex h-9 items-center">
            <AccountColorPicker
              value={account.color}
              onChange={(color) => void save({ color })}
              label={`Color for ${account.displayName}`}
            />
          </div>
        </div>
      </div>
    </li>
  );
}

export function AccountsSettings() {
  const router = useRouter();
  const accounts = useAccountStore((s) => s.accounts);
  const removeLocal = useAccountStore((s) => s.removeLocal);
  const [removing, setRemoving] = useState<Account | null>(null);
  useReconnectResult();

  async function confirmRemove() {
    if (!removing) return;
    const account = removing;
    setRemoving(null);
    try {
      await accountService.remove(account.id);
    } catch (e) {
      toast.error(`Couldn't remove ${account.displayName}`, { description: e instanceof Error ? e.message : undefined });
      return;
    }
    removeLocal(account.id);
    void useInboxStore.getState().refreshCounts();
    toast.success(`Removed ${account.displayName}`, {
      description: `Nothing was deleted from ${providerName(account)}.`,
    });
    if (accounts.length === 1) router.push("/onboarding");
  }

  return (
    <SettingsSection
      id="accounts"
      title="Connected accounts"
      description="Each account keeps its own color, so you can tell mail apart at a glance."
      action={
        accounts.length < 2 && (
          <Button asChild size="sm" variant="outline">
            <Link href="/onboarding?add=1">
              <Plus /> Connect account
            </Link>
          </Button>
        )
      }
    >
      <ul className={panel}>
        {accounts.map((a) => (
          <AccountRow key={a.id} account={a} onRemove={setRemoving} />
        ))}
      </ul>

      <Dialog open={!!removing} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.displayName}?</DialogTitle>
            <DialogDescription>
              Clearbox stops syncing {removing?.email} and clears its mail from this app. Nothing is deleted from{" "}
              {removing && providerName(removing)}, and you can connect it again any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep account</Button>
            </DialogClose>
            <Button variant="destructive" onClick={confirmRemove}>
              Remove account
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSection>
  );
}
