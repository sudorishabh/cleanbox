"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/common/kbd";
import { useUiStore } from "@/stores/ui-store";

const GROUPS: Array<{ title: string; items: Array<[string[], string]> }> = [
  {
    title: "Anywhere",
    items: [
      [["Ctrl", "K"], "Search and commands"],
      [["/"], "Search"],
      [["C"], "Compose"],
      [["?"], "Show this help"],
      [["G", "D"], "Go to Dashboard"],
      [["G", "I"], "Go to Inbox"],
      [["G", "F"], "Go to Follow-ups"],
      [["G", "C"], "Go to Meetings & Events"],
      [["G", "S"], "Go to Settings"],
    ],
  },
  {
    title: "Inbox",
    items: [
      [["J"], "Next email"],
      [["K"], "Previous email"],
      [["Enter"], "Open email"],
      [["E"], "Mark done"],
      [["S"], "Snooze until tomorrow"],
      [["R"], "Reply"],
      [["X"], "Select"],
      [["Esc"], "Close email or clear selection"],
    ],
  },
  {
    title: "Composer",
    items: [[["Ctrl", "Enter"], "Send"]],
  },
];

export function ShortcutsDialog() {
  const open = useUiStore((s) => s.shortcutsOpen);
  const setOpen = useUiStore((s) => s.setShortcutsOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Single keys work when you aren&apos;t typing in a field.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 sm:grid-cols-2">
          {GROUPS.map((group) => (
            <section key={group.title} className={group.title === "Anywhere" ? "sm:row-span-2" : undefined}>
              <h3 className="mb-2 text-xs font-medium text-muted-foreground">{group.title}</h3>
              <dl className="space-y-1.5">
                {group.items.map(([keys, label]) => (
                  <div key={label} className="flex items-center justify-between gap-4 text-sm">
                    <dt>{label}</dt>
                    <dd className="flex gap-1">
                      {keys.map((k, i) => (
                        <Kbd key={i}>{k}</Kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
