"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { EmailUsePoints } from "@/components/common/email-use";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { APP_NAME } from "@/lib/config";
import { dataService } from "@/services";
import { useSessionStore } from "@/stores/session-store";
import { SettingRow, SettingsSection, panel } from "./settings-section";

const POLL_MS = 1500;
const GIVE_UP_MS = 3 * 60_000;
const CONFIRM_WORD = "delete";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const reason = (e: unknown) => (e instanceof Error ? e.message : "Try again.");

/** Builds the export on the server, waits for it, then downloads it once. */
async function downloadExport() {
  const id = await dataService.startExport();
  const started = Date.now();
  for (;;) {
    const state = await dataService.exportState(id);
    if (state === "ready") break;
    if (state === "failed") throw new Error("The export couldn't be built. Try again.");
    if (Date.now() - started > GIVE_UP_MS) throw new Error("The export is taking too long. Try again in a few minutes.");
    await wait(POLL_MS);
  }
  // The file is sent as an attachment, so the page stays where it is.
  window.location.assign(dataService.exportFileUrl(id));
}

function DeleteAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const confirmed = typed.trim().toLowerCase() === CONFIRM_WORD;

  async function handleDelete() {
    setDeleting(true);
    try {
      await dataService.deleteAccount();
      useSessionStore.setState({ user: null, status: "signed-out" });
      toast.success("Your account was deleted", { description: "Clearbox no longer has access to your mailboxes." });
      router.replace("/sign-in");
    } catch (e) {
      setDeleting(false);
      toast.error("Your account wasn't deleted", { description: reason(e) });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (deleting) return;
        if (!next) setTyped("");
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete your Clearbox account?</DialogTitle>
          <DialogDescription>
            Clearbox disconnects every mailbox, removes its access at Google and Microsoft, and deletes everything it stores
            about you. This can&apos;t be undone. Your email stays in Gmail and Outlook.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="confirm-delete">Type {CONFIRM_WORD} to confirm</Label>
          <Input id="confirm-delete" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" disabled={deleting} />
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={deleting}>
              Keep my account
            </Button>
          </DialogClose>
          <Button variant="destructive" onClick={handleDelete} disabled={!confirmed || deleting}>
            <Trash2 /> {deleting ? "Deleting…" : "Delete account"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Download everything Clearbox stores about you, or delete the account. */
export function DataSettings() {
  const [exporting, setExporting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  async function handleExport() {
    setExporting(true);
    try {
      await downloadExport();
      toast.success("Your data is downloading", { description: "The link works once. Start again for a new copy." });
    } catch (e) {
      toast.error("Your data wasn't downloaded", { description: reason(e) });
    } finally {
      setExporting(false);
    }
  }

  return (
    <SettingsSection id="your-data" title="Your data" description="What Clearbox stores about you, and how to remove it.">
      <div className={panel}>
        <SettingRow
          title="Download your data"
          description="A JSON file with your conversations' details, categories, reminders, meetings and settings. Email bodies and attachments stay in your mailbox."
        >
          <Button variant="outline" onClick={handleExport} disabled={exporting}>
            <Download /> {exporting ? "Preparing…" : "Download data"}
          </Button>
        </SettingRow>
        <SettingRow title="Delete your account" description="Disconnects every mailbox and deletes everything Clearbox stores about you.">
          <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
            <Trash2 /> Delete account
          </Button>
        </SettingRow>
      </div>
      <DeleteAccountDialog open={deleteOpen} onOpenChange={setDeleteOpen} />
    </SettingsSection>
  );
}

/** The short privacy summary, the same one shown before connecting a mailbox. */
export function EmailUseSettings() {
  return (
    <SettingsSection id="email-use" title={`How ${APP_NAME} uses your email`}>
      <div className="rounded-xl border bg-card p-4">
        <EmailUsePoints />
      </div>
    </SettingsSection>
  );
}
