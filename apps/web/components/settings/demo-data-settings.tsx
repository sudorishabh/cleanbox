"use client";

import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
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
import { devTools } from "@/services";
import { SettingRow, SettingsSection, panel } from "./settings-section";

/** Survives the reload so the confirmation shows on the fresh page. */
const JUST_RESET = "clearbox:just-reset";

export function DemoDataSettings() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (sessionStorage.getItem(JUST_RESET)) {
      sessionStorage.removeItem(JUST_RESET);
      toast.success("Demo data reset", { description: "Every email, setting and account edit is back to the start." });
    }
  }, []);

  async function reset() {
    setBusy(true);
    await devTools.resetDemoData();
    sessionStorage.setItem(JUST_RESET, "1");
    // A full reload is the simplest way to rebuild the mock data and every store from scratch.
    window.location.reload();
  }

  return (
    <SettingsSection
      id="demo-data"
      title="Demo data"
      description="This prototype saves your changes in this browser so they survive a reload."
    >
      <div className={panel}>
        <SettingRow
          title="Reset demo data"
          description="Puts every email, category, rule and setting back the way the demo started. Your accounts stay connected."
        >
          <Button variant="outline" onClick={() => setOpen(true)}>
            <RotateCcw /> Reset demo data
          </Button>
        </SettingRow>
      </div>

      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset demo data?</DialogTitle>
            <DialogDescription>
              Statuses, categories, snoozes and read states go back to the originals, and settings return to their
              defaults. This can&apos;t be undone. Your connected accounts and theme stay as they are.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>
                Keep my changes
              </Button>
            </DialogClose>
            <Button variant="destructive" onClick={reset} disabled={busy}>
              {busy ? "Resetting…" : "Reset demo data"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSection>
  );
}
