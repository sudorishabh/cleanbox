"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Wordmark } from "@/components/shell/logo";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { APP_NAME } from "@/lib/config";
import type { Account, AccountColor, Counts, Provider } from "@/lib/types";
import { accountService, emailService } from "@/services";
import { useAccountStore } from "@/stores/account-store";
import { DoneStep, PROVIDER_NAME, PermissionStep, ProviderStep, SyncStep, WelcomeStep } from "./steps";

type Step =
  | { name: "welcome" }
  | { name: "provider" }
  | { name: "permissions"; provider: Provider; busy?: boolean; error?: string }
  | { name: "sync"; provider: Provider; percent: number; label: string }
  | { name: "done"; accountId: string; counts: Counts | null };

/** The connect flow is a real sequence, so it gets numbered steps. */
const FLOW: Step["name"][] = ["provider", "permissions", "sync", "done"];
const FLOW_LABEL = ["Choose", "Allow", "Sync", "Personalize"];

function Progress({ step }: { step: Step["name"] }) {
  const index = FLOW.indexOf(step);
  if (index === -1) return null;
  return (
    <ol className="flex items-center gap-2 text-xs" aria-label={`Step ${index + 1} of ${FLOW.length}`}>
      {FLOW_LABEL.map((label, i) => (
        <li key={label} className="flex items-center gap-2" aria-current={i === index ? "step" : undefined}>
          <span
            className={
              i < index
                ? "flex size-5 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground"
                : i === index
                  ? "flex size-5 items-center justify-center rounded-full border-2 border-primary text-[10px] font-semibold"
                  : "flex size-5 items-center justify-center rounded-full border text-[10px] text-muted-foreground"
            }
          >
            {i + 1}
          </span>
          <span className={i === index ? "font-medium" : "hidden text-muted-foreground sm:inline"}>{label}</span>
          {i < FLOW_LABEL.length - 1 && <span aria-hidden className="h-px w-4 bg-border sm:w-8" />}
        </li>
      ))}
    </ol>
  );
}

/**
 * Mock OAuth onboarding: welcome, choose a provider, approve permissions,
 * watch the first sync, then name and color the account. Repeatable for a
 * second account; `?add=1` skips the welcome for people already set up.
 */
export function OnboardingFlow() {
  const router = useRouter();
  const adding = useSearchParams().get("add") === "1";
  const accounts = useAccountStore((s) => s.accounts);
  const loadAccounts = useAccountStore((s) => s.load);
  const upsert = useAccountStore((s) => s.upsert);
  const [step, setStep] = useState<Step>(adding ? { name: "provider" } : { name: "welcome" });

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  async function allow(provider: Provider) {
    setStep({ name: "permissions", provider, busy: true });
    let account: Account;
    try {
      account = await accountService.connect(provider);
    } catch (e) {
      setStep({
        name: "permissions",
        provider,
        error: e instanceof Error ? e.message : `Couldn't connect to ${PROVIDER_NAME[provider]}. Try again.`,
      });
      return;
    }
    upsert(account);
    setStep({ name: "sync", provider, percent: 0, label: "" });
    const synced = await accountService.sync(account.id, ({ percent, label }) =>
      setStep({ name: "sync", provider, percent, label }),
    );
    upsert(synced);
    const counts = await emailService.getCounts({ accountIds: [synced.id] }).catch(() => null);
    setStep({ name: "done", accountId: synced.id, counts });
  }

  async function save(id: string, patch: { displayName?: string; color?: AccountColor }) {
    const current = accounts.find((a) => a.id === id);
    if (current) upsert({ ...current, ...patch });
    upsert(await accountService.update(id, patch));
  }

  const doneAccount = step.name === "done" ? accounts.find((a) => a.id === step.accountId) : undefined;

  return (
    <div className="flex min-h-svh flex-col">
      <header className="flex items-center justify-between gap-4 px-5 py-4 sm:px-8">
        <Wordmark />
        <div className="flex items-center gap-4">
          <Progress step={step.name} />
          <ThemeToggle />
        </div>
      </header>
      <main className="flex flex-1 items-center px-5 pt-6 pb-16 sm:px-8">
        <div className="mx-auto w-full max-w-5xl">
          {step.name === "welcome" && <WelcomeStep onStart={() => setStep({ name: "provider" })} />}
          {step.name === "provider" && (
            <ProviderStep
              connected={accounts}
              onChoose={(provider) => setStep({ name: "permissions", provider })}
              onSkip={accounts.length ? () => router.push("/dashboard") : adding ? () => router.back() : undefined}
            />
          )}
          {step.name === "permissions" && (
            <PermissionStep
              provider={step.provider}
              busy={!!step.busy}
              error={step.error}
              onAllow={() => void allow(step.provider)}
              onCancel={() => {
                setStep({ name: "provider" });
                toast("Nothing was connected", { description: `${APP_NAME} didn't get access to ${PROVIDER_NAME[step.provider]}.` });
              }}
            />
          )}
          {step.name === "sync" && <SyncStep provider={step.provider} percent={step.percent} label={step.label} />}
          {step.name === "done" && doneAccount && (
            <DoneStep
              key={doneAccount.id}
              account={doneAccount}
              counts={step.counts}
              canAddAnother={accounts.length < 2}
              onSave={(patch) => void save(doneAccount.id, patch)}
              onAddAnother={() => setStep({ name: "provider" })}
              onFinish={() => router.push("/dashboard")}
            />
          )}
        </div>
      </main>
    </div>
  );
}
