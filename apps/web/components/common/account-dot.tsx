"use client";

import { ACCOUNT_COLOR_CLASSES } from "@/lib/categories";
import type { Account } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAccount } from "@/stores/account-store";

/** The account's color tag. Labelled for screen readers. */
export function AccountDot({
  accountId,
  account: given,
  className,
}: {
  accountId?: string;
  account?: Account;
  className?: string;
}) {
  const fromStore = useAccount(accountId);
  const account = given ?? fromStore;
  if (!account) return null;
  return (
    <span
      role="img"
      aria-label={`${account.displayName} (${account.provider === "gmail" ? "Gmail" : "Outlook"})`}
      title={`${account.displayName} · ${account.email}`}
      className={cn("inline-block size-2 shrink-0 rounded-full", ACCOUNT_COLOR_CLASSES[account.color].dot, className)}
    />
  );
}

export function ProviderMark({ provider, className }: { provider: Account["provider"]; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold text-white",
        provider === "gmail" ? "bg-[#d93025]" : "bg-[#0a64c8]",
        className,
      )}
    >
      {provider === "gmail" ? "G" : "O"}
    </span>
  );
}
