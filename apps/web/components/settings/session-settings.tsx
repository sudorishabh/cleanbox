"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { authService, type SignInProvider } from "@/services";
import { useSessionStore } from "@/stores/session-store";
import { SettingRow, SettingsSection, panel } from "./settings-section";

const PROVIDERS: { id: SignInProvider; name: string }[] = [
  { id: "google", name: "Google" },
  { id: "microsoft", name: "Microsoft" },
];

const LINK_ERRORS: Record<string, string> = {
  access_denied: "Linking was cancelled.",
  identity_in_use: "That account already signs in to a different Clearbox account.",
  already_linked: "A different account from that provider is already linked here.",
  session_changed: "You signed in as someone else while linking. Start again from this page.",
  state_mismatch: "That link didn't start in this browser. Start again from this page.",
  state_expired: "Linking took too long or was already finished. Start again.",
  sign_in_failed: "The provider couldn't confirm that account. Try again.",
  provider_not_configured: "That sign-in option isn't set up on this server yet.",
};

/** Reads the result the API's link callback put in the URL, once, then removes it. */
function useLinkResult(onResult: () => void) {
  useEffect(() => {
    const url = new URL(window.location.href);
    const linked = url.searchParams.get("linked");
    const error = url.searchParams.get("link_error");
    if (!linked && !error) return;
    const name = PROVIDERS.find((p) => p.id === linked)?.name;
    if (name) toast.success(`Linked your ${name} account`, { description: `You can now sign in with ${name}.` });
    if (error) toast.error("Couldn't link the account", { description: LINK_ERRORS[error] ?? "Try again." });
    url.searchParams.delete("linked");
    url.searchParams.delete("link_error");
    url.hash = "sign-in";
    window.history.replaceState(null, "", url);
    onResult();
  }, [onResult]);
}

/** The Clearbox account itself, separate from the mailboxes connected to it. */
export function SessionSettings() {
  const router = useRouter();
  const user = useSessionStore((s) => s.user);
  const signOut = useSessionStore((s) => s.signOut);
  const reload = useSessionStore((s) => s.reload);
  const [busy, setBusy] = useState<"sign-out" | SignInProvider | null>(null);

  useLinkResult(reload);

  async function handleSignOut() {
    setBusy("sign-out");
    try {
      await signOut();
      router.replace("/sign-in");
    } catch (error) {
      setBusy(null);
      toast.error("Couldn't sign out", { description: error instanceof Error ? error.message : undefined });
    }
  }

  async function handleLink(provider: SignInProvider) {
    setBusy(provider);
    try {
      window.location.assign(await authService.startLink(provider));
    } catch (error) {
      setBusy(null);
      toast.error("Couldn't start linking", { description: error instanceof Error ? error.message : undefined });
    }
  }

  return (
    <SettingsSection id="sign-in" title="Sign-in" description="The account you use to open Clearbox.">
      <div className={panel}>
        <SettingRow title={user?.name ?? "Signed in"} description={user?.email}>
          <Button variant="outline" onClick={handleSignOut} disabled={busy !== null}>
            <LogOut /> {busy === "sign-out" ? "Signing out…" : "Sign out"}
          </Button>
        </SettingRow>
        {PROVIDERS.map((p) => {
          const identity = user?.identities.find((i) => i.method === p.id);
          return (
            <SettingRow
              key={p.id}
              title={p.name}
              description={identity ? `Signs in as ${identity.email}` : `Not linked. Link it to sign in with ${p.name} too.`}
            >
              {identity ? (
                <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <Check className="size-4" aria-hidden /> Linked
                </span>
              ) : (
                <Button variant="outline" onClick={() => handleLink(p.id)} disabled={busy !== null}>
                  {busy === p.id ? "Opening…" : `Link ${p.name} account`}
                </Button>
              )}
            </SettingRow>
          );
        })}
      </div>
    </SettingsSection>
  );
}
