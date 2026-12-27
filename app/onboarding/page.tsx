"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { accountService } from "@/services";

/** Temporary: replaced by the full mock OAuth flow in the onboarding step. */
export default function OnboardingPage() {
  const router = useRouter();
  async function connectAll() {
    for (const provider of ["gmail", "outlook"] as const) {
      const account = await accountService.connect(provider);
      await accountService.sync(account.id);
    }
    router.replace("/dashboard");
  }
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4">
      <p className="text-sm text-muted-foreground">Onboarding is being built.</p>
      <Button onClick={connectAll}>Connect demo accounts</Button>
    </main>
  );
}
