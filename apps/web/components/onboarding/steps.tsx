"use client";

import { useState } from "react";
import { CalendarClock, Check, CircleCheck, Eye, Loader2, Lock, PenLine, Send } from "lucide-react";
import { ProviderMark } from "@/components/common/account-dot";
import { AiBadge } from "@/components/common/ai";
import { StatusChip, TypeChip } from "@/components/common/category-chip";
import { EmailUseDisclosure } from "@/components/common/email-use";
import { AccountColorPicker } from "@/components/settings/accounts-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { APP_NAME } from "@/lib/config";
import { USE_MOCK } from "@/lib/env";
import type { Account, AccountColor, ActionStatus, Counts, EmailType, Provider } from "@/lib/types";
import { cn } from "@/lib/utils";

export const PROVIDER_NAME: Record<Provider, string> = { gmail: "Gmail", outlook: "Outlook" };
const PROVIDER_COMPANY: Record<Provider, string> = { gmail: "Google", outlook: "Microsoft" };

function StepHeading({ title, description }: { title: string; description?: React.ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
      {description && <p className="mt-2 text-sm text-muted-foreground">{description}</p>}
    </div>
  );
}

// ---------- 1. Welcome ----------

const PREVIEW: { from: string; subject: string; status: ActionStatus; type?: EmailType }[] = [
  { from: "Priya Shah", subject: "Q3 roadmap deck: need your input by Thursday", status: "needs_reply" },
  { from: "Rachel Kim", subject: "Invitation: Board prep sync", status: "needs_reply", type: "meeting" },
  { from: "Harborline Insurance", subject: "Claim HL-30984: documents received", status: "follow_up_due" },
  { from: "Ledgerly", subject: "Loop Logistics paid invoice INV-2036", status: "fyi", type: "receipt" },
];

export function WelcomeStep({ onStart }: { onStart(): void }) {
  return (
    <div className="grid items-center gap-10 lg:grid-cols-[1fr_1.1fr]">
      <div>
        <h1 className="font-serif text-4xl leading-[1.1] tracking-tight text-balance sm:text-5xl">
          Your inbox, sorted by what you need to do.
        </h1>
        <p className="mt-4 max-w-md text-base text-muted-foreground">
          {APP_NAME} reads Gmail and Outlook together and files every email as Needs Reply, Waiting on Others,
          Follow-up Due and more, so you can work from one calm list.
        </p>
        <Button size="lg" className="mt-8" onClick={onStart}>
          Connect your first account
        </Button>
        <p className="mt-3 text-xs text-muted-foreground">
          {USE_MOCK
            ? "This is a demo. Nothing signs in for real and no email leaves your browser."
            : "Connecting a mailbox is still a demo: it adds sample email, and no email leaves your browser."}
        </p>
      </div>
      <figure aria-label="Example of sorted email" className="rounded-2xl border bg-card p-2 shadow-sm">
        <ul className="divide-y">
          {PREVIEW.map((row) => (
            <li key={row.subject} className="flex flex-col gap-1.5 px-3 py-3">
              <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{row.from}</span>
                <span className="flex gap-1">
                  <StatusChip status={row.status} />
                  {row.type && <TypeChip type={row.type} />}
                </span>
              </span>
              <span className="truncate text-sm">{row.subject}</span>
            </li>
          ))}
        </ul>
        <figcaption className="flex items-center gap-2 border-t px-3 pt-2.5 pb-1 text-xs text-muted-foreground">
          <AiBadge label={null} /> Sorted automatically. Correct any email in one click and it learns.
        </figcaption>
      </figure>
    </div>
  );
}

// ---------- 2. Choose provider ----------

export function ProviderStep({
  connected,
  onChoose,
  onSkip,
}: {
  connected: Account[];
  onChoose(provider: Provider): void;
  onSkip?: () => void;
}) {
  return (
    <div className="mx-auto max-w-md">
      <StepHeading
        title={connected.length ? "Connect another account" : "Connect an email account"}
        description="Add every mailbox you work from, like your company and consulting accounts. Each gets its own color."
      />
      <div className="space-y-3">
        {(["gmail", "outlook"] as const).map((p) => {
          const account = connected.find((a) => a.provider === p);
          return (
            <button
              key={p}
              type="button"
              disabled={!!account}
              onClick={() => onChoose(p)}
              className="flex w-full items-center gap-4 rounded-xl border bg-card p-4 text-left transition-colors hover:bg-muted/50 disabled:cursor-default disabled:hover:bg-card"
            >
              <ProviderMark provider={p} className="size-10 rounded-lg text-base" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{PROVIDER_NAME[p]}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {account ? account.email : `Sign in with your ${PROVIDER_COMPANY[p]} account`}
                </span>
              </span>
              {account ? (
                <span className="flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  <Check className="size-3.5" /> Connected
                </span>
              ) : (
                <span className="text-sm font-medium">Connect</span>
              )}
            </button>
          );
        })}
      </div>
      {onSkip && (
        <Button variant="ghost" className="mt-6 w-full" onClick={onSkip}>
          {connected.length ? "I'm done, go to my dashboard" : "Cancel"}
        </Button>
      )}
    </div>
  );
}

// ---------- 3. Permissions ----------

/** Gmail files mail with labels, Outlook with folders. */
const permissionsFor = (provider: Provider) => [
  { icon: Eye, title: "Read your email", why: "To sort it and write summaries." },
  { icon: Send, title: "Send email as you", why: "Only when you press Send or schedule a message." },
  {
    icon: PenLine,
    title: `Manage drafts and ${provider === "gmail" ? "labels" : "folders"}`,
    why: "To keep categories in step with your mailbox.",
  },
  { icon: CalendarClock, title: "See calendar invites", why: "To show meetings next to the emails they came from." },
];

export function PermissionStep({
  provider,
  busy,
  error,
  onAllow,
  onCancel,
}: {
  provider: Provider;
  busy: boolean;
  error?: string;
  onAllow(): void;
  onCancel(): void;
}) {
  return (
    <div className="mx-auto max-w-md">
      <StepHeading
        title={`Allow ${APP_NAME} to use ${PROVIDER_NAME[provider]}`}
        description={`${PROVIDER_COMPANY[provider]} will ask you to approve these permissions. You can revoke them any time.`}
      />
      <ul className="divide-y rounded-xl border bg-card">
        {permissionsFor(provider).map(({ icon: Icon, title, why }) => (
          <li key={title} className="flex gap-3 p-4">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
              <Icon aria-hidden className="size-4" />
            </span>
            <span>
              <span className="block text-sm font-medium">{title}</span>
              <span className="block text-sm text-muted-foreground">{why}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 flex items-start gap-2 text-xs text-muted-foreground">
        <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        Your email is never sold or used to train AI models.
      </p>
      <EmailUseDisclosure />
      {error && (
        <p role="alert" className="mt-4 rounded-md bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-6 flex gap-2">
        <Button variant="outline" className="flex-1" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button className="flex-1" onClick={onAllow} disabled={busy}>
          {busy && <Loader2 className="animate-spin" />}
          {busy ? `Waiting for ${PROVIDER_COMPANY[provider]}…` : "Allow access"}
        </Button>
      </div>
    </div>
  );
}

// ---------- 4. Sync ----------

export const SYNC_LABELS = [
  "Reading your folders",
  "Downloading recent messages",
  "Sorting by what needs you",
  "Finding meetings and follow-ups",
  "Almost done",
];

export function SyncStep({ provider, percent, label }: { provider: Provider; percent: number; label: string }) {
  const current = SYNC_LABELS.indexOf(label);
  const done = percent >= 100;
  return (
    <div className="mx-auto max-w-md">
      <StepHeading
        title={`Setting up ${PROVIDER_NAME[provider]}`}
        description="This takes a few seconds. Most of your recent mail will be sorted when you arrive."
      />
      <div
        role="progressbar"
        aria-label="Sync progress"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${percent}%` }} />
      </div>
      <ol className="mt-6 space-y-3" aria-live="polite">
        {SYNC_LABELS.map((step, i) => {
          const state = done || i < current ? "done" : i === current ? "active" : "todo";
          return (
            <li key={step} className={cn("flex items-center gap-3 text-sm", state === "todo" && "text-muted-foreground")}>
              <span className="flex size-5 items-center justify-center">
                {state === "done" ? (
                  <CircleCheck aria-hidden className="size-5 text-emerald-600 dark:text-emerald-400" />
                ) : state === "active" ? (
                  <Loader2 aria-hidden className="size-4 animate-spin" />
                ) : (
                  <span aria-hidden className="size-1.5 rounded-full bg-border" />
                )}
              </span>
              <span className={cn(state === "active" && "font-medium")}>{step}</span>
              <span className="sr-only">{state === "done" ? "(done)" : state === "active" ? "(in progress)" : ""}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ---------- 5. Done ----------

export function DoneStep({
  account,
  counts,
  canAddAnother,
  onSave,
  onAddAnother,
  onFinish,
}: {
  account: Account;
  counts: Counts | null;
  canAddAnother: boolean;
  onSave(patch: { displayName?: string; color?: AccountColor }): void;
  onAddAnother(): void;
  onFinish(): void;
}) {
  // Keyed by account id in the parent, so this resets for each new account.
  const [name, setName] = useState(account.displayName);

  return (
    <div className="mx-auto max-w-md">
      <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-emerald-50 dark:bg-emerald-500/15">
        <Check aria-hidden className="size-5 text-emerald-700 dark:text-emerald-400" />
      </span>
      <StepHeading
        title={`${PROVIDER_NAME[account.provider]} is connected`}
        description={
          counts ? (
            <>
              We sorted {counts.total} conversations from {account.email}.
            </>
          ) : (
            account.email
          )
        }
      />
      {account.syncState === "synced" && account.syncProgress && (
        <p className="-mt-3 mb-5 flex items-center gap-2 text-sm text-muted-foreground">
          <AiBadge label={account.syncProgress.label} />
          <span>The rest fills in while you work.</span>
        </p>
      )}
      {counts && (
        <ul className="mb-6 flex flex-wrap gap-2" aria-label="What we found">
          {(["needs_reply", "follow_up_due", "waiting"] as const).map((s) =>
            counts.byStatus[s] ? (
              <li key={s} className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm">
                <span className="font-semibold tabular-nums">{counts.byStatus[s]}</span>
                <StatusChip status={s} />
              </li>
            ) : null,
          )}
          {counts.byType.meeting > 0 && (
            <li className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm">
              <span className="font-semibold tabular-nums">{counts.byType.meeting}</span>
              <TypeChip type="meeting" />
            </li>
          )}
        </ul>
      )}

      <div className="space-y-4 rounded-xl border bg-card p-4">
        <div className="space-y-1.5">
          <label htmlFor="account-name" className="text-sm font-medium">
            What should we call this account?
          </label>
          <Input
            id="account-name"
            value={name}
            maxLength={24}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name.trim() !== account.displayName && onSave({ displayName: name.trim() })}
          />
        </div>
        <div className="space-y-2">
          <span className="text-sm font-medium">Color</span>
          <AccountColorPicker value={account.color} onChange={(color) => onSave({ color })} label="Account color" />
          <p className="text-xs text-muted-foreground">Shown as a dot next to every email from this account.</p>
        </div>
      </div>

      <div className="mt-6 flex flex-col gap-2 sm:flex-row">
        {canAddAnother && (
          <Button variant="outline" className="flex-1" onClick={onAddAnother}>
            Connect another account
          </Button>
        )}
        <Button
          className="flex-1"
          onClick={() => {
            if (name.trim() && name.trim() !== account.displayName) onSave({ displayName: name.trim() });
            onFinish();
          }}
        >
          Go to my dashboard
        </Button>
      </div>
    </div>
  );
}
