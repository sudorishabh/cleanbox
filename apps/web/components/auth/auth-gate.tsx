"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { LogoMark } from "@/components/shell/logo";
import { Button } from "@/components/ui/button";
import { useSessionStore } from "@/stores/session-store";

/** Shows its children only to a signed-in user, and sends everyone else to sign in. */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const status = useSessionStore((s) => s.status);
  const load = useSessionStore((s) => s.load);

  useEffect(() => {
    void load().then((user) => {
      if (user || useSessionStore.getState().status === "error") return;
      // Read in the effect rather than with useSearchParams, so the gate needs no Suspense.
      const next = window.location.pathname + window.location.search;
      router.replace(`/sign-in?next=${encodeURIComponent(next)}`);
    });
  }, [load, router]);

  if (status === "signed-in") return children;

  if (status === "error") {
    return (
      <div role="alert" className="flex min-h-svh flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm font-medium">Can&apos;t reach Clearbox right now.</p>
        <p className="max-w-sm text-sm text-muted-foreground">Check your connection, then try again.</p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          <RotateCcw /> Try again
        </Button>
      </div>
    );
  }

  return (
    <div role="status" aria-label="Checking your session" className="flex min-h-svh items-center justify-center">
      <LogoMark className="size-8 animate-pulse" />
    </div>
  );
}
