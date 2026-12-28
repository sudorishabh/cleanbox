"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useSessionStore } from "@/stores/session-store";
import { SettingRow, SettingsSection, panel } from "./settings-section";

/** The Clearbox account itself, separate from the mailboxes connected to it. */
export function SessionSettings() {
  const router = useRouter();
  const user = useSessionStore((s) => s.user);
  const signOut = useSessionStore((s) => s.signOut);
  const [busy, setBusy] = useState(false);

  async function handleSignOut() {
    setBusy(true);
    try {
      await signOut();
      router.replace("/sign-in");
    } catch (error) {
      setBusy(false);
      toast.error("Couldn't sign out", { description: error instanceof Error ? error.message : undefined });
    }
  }

  return (
    <SettingsSection id="sign-in" title="Sign-in" description="The account you use to open Clearbox.">
      <div className={panel}>
        <SettingRow title={user?.name ?? "Signed in"} description={user?.email}>
          <Button variant="outline" onClick={handleSignOut} disabled={busy}>
            <LogOut /> {busy ? "Signing out…" : "Sign out"}
          </Button>
        </SettingRow>
      </div>
    </SettingsSection>
  );
}
