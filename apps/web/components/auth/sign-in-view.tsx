"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CircleAlert } from "lucide-react";
import { Wordmark } from "@/components/shell/logo";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { Button } from "@/components/ui/button";
import { APP_NAME } from "@/lib/config";
import { authService, type SignInProvider } from "@/services";

const PROVIDERS: { id: SignInProvider; label: string; mark: string; color: string }[] = [
  { id: "google", label: "Continue with Google", mark: "G", color: "bg-[#d93025]" },
  { id: "microsoft", label: "Continue with Microsoft", mark: "M", color: "bg-[#0a64c8]" },
];

/** Messages for the error codes the API puts on /sign-in?error=… */
const ERRORS: Record<string, string> = {
  access_denied: "Sign-in was cancelled. Choose an account to continue.",
  email_in_use:
    "That email already has a Clearbox account under a different sign-in. Sign in the way you did before, then link this one in Settings.",
  provider_not_configured: "That sign-in option isn't set up on this server yet.",
  state_mismatch: "That sign-in link didn't start in this browser. Start again here.",
  state_expired: "That sign-in took too long or was already used. Start again.",
};
const FALLBACK_ERROR = "Sign-in didn't complete. Try again.";

/** Only app paths, so a crafted link can't send you to another site after sign-in. */
function safeNext(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

export function SignInView() {
  const params = useSearchParams();
  const errorCode = params.get("error");
  const next = safeNext(params.get("next"));

  return (
    <div className="flex min-h-svh flex-col">
      <header className="flex items-center justify-between gap-4 px-5 py-4 sm:px-8">
        <Wordmark />
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-center px-5 pt-6 pb-16 sm:px-8">
        <div className="mx-auto w-full max-w-sm">
          <h1 className="font-serif text-4xl leading-[1.1] tracking-tight text-balance">Sign in to {APP_NAME}</h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Use your Google or Microsoft account. Signing in doesn&apos;t give {APP_NAME} access to your email; you
            connect mailboxes separately, and choose which ones.
          </p>

          {errorCode && (
            <p role="alert" className="mt-6 flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
              {ERRORS[errorCode] ?? FALLBACK_ERROR}
            </p>
          )}

          <div className="mt-8 flex flex-col gap-3">
            {PROVIDERS.map((p) => (
              <Button key={p.id} asChild variant="outline" size="lg" className="justify-start gap-3">
                <a href={authService.signInUrl(p.id, next)}>
                  <span
                    aria-hidden
                    className={`inline-flex size-5 items-center justify-center rounded-md text-[10px] font-bold text-white ${p.color}`}
                  >
                    {p.mark}
                  </span>
                  {p.label}
                </a>
              </Button>
            ))}
          </div>

          <p className="mt-8 text-xs text-muted-foreground">
            By continuing you agree to how {APP_NAME} handles your data, described in the{" "}
            <Link href="/privacy" className="underline underline-offset-4 hover:text-foreground">
              privacy policy
            </Link>
            .
          </p>
        </div>
      </main>
    </div>
  );
}
