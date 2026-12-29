"use client";

import { useState } from "react";
import { addDays, format, nextMonday, set } from "date-fns";
import { ChevronDown, Clock, Send, Sparkles, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { AccountDot } from "@/components/common/account-dot";
import { AiBadge } from "@/components/common/ai";
import { Kbd } from "@/components/common/kbd";
import { textToHtml } from "@/lib/text";
import { aiService, emailService, FOLLOW_UPS_LIVE, SAMPLE_MAIL, type RewriteMode } from "@/services";
import { useAiLive } from "@/stores/session-store";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { useAccountStore } from "@/stores/account-store";
import { useActivityStore } from "@/stores/activity-store";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore, type ComposerDraft } from "@/stores/ui-store";
import { RichTextEditor, useComposerEditor } from "./rich-text-editor";

const AI_ACTIONS: Array<{ mode: RewriteMode; label: string }> = [
  { mode: "rewrite", label: "Rewrite" },
  { mode: "shorten", label: "Make shorter" },
  { mode: "formal", label: "More formal" },
  { mode: "friendly", label: "More friendly" },
  { mode: "grammar", label: "Fix spelling & grammar" },
];

const at8 = (d: Date) => set(d, { hours: 8, minutes: 0, seconds: 0, milliseconds: 0 });
const SCHEDULE_PRESETS = [
  { id: "tomorrow", label: "Tomorrow morning", resolve: (now: Date) => at8(addDays(now, 1)) },
  { id: "monday", label: "Monday morning", resolve: (now: Date) => at8(nextMonday(now)) },
  { id: "two-days", label: "In 2 days", resolve: (now: Date) => at8(addDays(now, 2)) },
];

const TITLES: Record<ComposerDraft["mode"], string> = {
  new: "New message",
  reply: "Reply",
  forward: "Forward",
  nudge: "Follow-up nudge",
};

function splitAddresses(value: string) {
  return value
    .split(/[,;\s]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function ComposerForm({ draft, onClose }: { draft: ComposerDraft; onClose: () => void }) {
  const accounts = useAccountStore((s) => s.accounts);
  const openComposer = useUiStore((s) => s.openComposer);
  const defaultDays = useSettingsStore((s) => s.settings.defaultFollowUpDays);
  const replaceThread = useInboxStore((s) => s.replaceThread);
  const refreshCounts = useInboxStore((s) => s.refreshCounts);
  const loadThreads = useInboxStore((s) => s.loadThreads);
  const loadActivity = useActivityStore((s) => s.load);
  const cancelSend = useActivityStore((s) => s.cancel);

  const [accountId, setAccountId] = useState(draft.accountId ?? accounts[0]?.id ?? "");
  const [to, setTo] = useState(draft.to);
  const [subject, setSubject] = useState(draft.subject);
  const [remind, setRemind] = useState(draft.mode !== "forward");
  const [remindDays, setRemindDays] = useState(String(defaultDays));
  const [aiDrafted, setAiDrafted] = useState(!!draft.aiDrafted);
  const [aiBusy, setAiBusy] = useState<RewriteMode | null>(null);
  const aiLive = useAiLive();
  const [previousHtml, setPreviousHtml] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const editor = useComposerEditor(textToHtml(draft.body), draft.mode === "new" ? "Write your message…" : "Write your reply…");
  const bodyText = () => editor?.getText({ blockSeparator: "\n\n" }).trim() ?? "";

  async function assist(mode: RewriteMode) {
    if (!editor) return;
    const text = bodyText();
    if (!text) {
      toast("Write something first, then ask AI to improve it.");
      return;
    }
    setAiBusy(mode);
    const before = editor.getHTML();
    try {
      const result = await aiService.rewrite(text, mode);
      setPreviousHtml(before);
      editor.commands.setContent(textToHtml(result));
      setAiDrafted(true);
    } catch (e) {
      toast.error("Couldn't rewrite it", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setAiBusy(null);
    }
  }

  function undoAssist() {
    if (!editor || previousHtml === null) return;
    editor.commands.setContent(previousHtml);
    setPreviousHtml(null);
  }

  async function send(scheduledFor?: Date) {
    const recipients = splitAddresses(to);
    if (!recipients.length) {
      setError("Add at least one recipient.");
      return;
    }
    if (!bodyText()) {
      setError("Your message is empty.");
      return;
    }
    setError(null);
    setSending(true);
    const snapshot: ComposerDraft = { ...draft, accountId, to, subject, body: bodyText(), aiDrafted };
    const reminding = FOLLOW_UPS_LIVE && remind;
    let result: Awaited<ReturnType<typeof emailService.send>>;
    try {
      result = await emailService.send({
        accountId,
        threadId: draft.threadId,
        to: recipients,
        subject,
        bodyText: snapshot.body,
        scheduledFor: scheduledFor?.toISOString(),
        remindAfterDays: reminding ? Number(remindDays) : undefined,
      });
    } catch (e) {
      // The draft stays open, so nothing typed is lost.
      setError(e instanceof Error ? e.message : "Couldn't send. Try again.");
      return;
    } finally {
      setSending(false);
    }
    onClose();

    if (draft.threadId) {
      const updated = await emailService.getThread(draft.threadId);
      if (updated) replaceThread(updated);
      void loadThreads(useInboxStore.getState().filter, { silent: true });
    }
    void refreshCounts();

    const title = scheduledFor ? `Scheduled for ${format(scheduledFor, "EEE, MMM d 'at' h:mm a")}` : "Sent";
    if (SAMPLE_MAIL) {
      const reminder = reminding ? ` We'll remind you if there's no reply in ${remindDays} days.` : "";
      toast.success(title, {
        description: `This is a prototype, so nothing was actually sent.${reminder}`,
        action: scheduledFor ? { label: "Edit", onClick: () => openComposer(snapshot) } : undefined,
      });
      return;
    }
    const scheduledId = result.scheduledId;
    if (!scheduledId) {
      toast.success(title);
      return;
    }
    void loadActivity().catch(() => {});
    toast.success(title, {
      description: "It waits in your Drafts until then. Edits you make to the draft are sent too.",
      action: { label: "Cancel send", onClick: () => void cancelScheduled(scheduledId) },
    });
  }

  async function cancelScheduled(id: string) {
    try {
      await cancelSend(id);
      toast.success("Send canceled", { description: "The message is still in your Drafts." });
    } catch (e) {
      toast.error("Couldn't cancel it", { description: e instanceof Error ? e.message : undefined });
    }
  }

  function discard() {
    const snapshot: ComposerDraft = { ...draft, accountId, to, subject, body: bodyText(), aiDrafted };
    onClose();
    toast("Draft discarded", { action: { label: "Undo", onClick: () => openComposer(snapshot) } });
  }

  useHotkeys({ "mod+enter": () => void send() });

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="divide-y border-y">
        <div className="flex items-center gap-3 px-4 py-1.5">
          <Label htmlFor="composer-from" className="w-14 shrink-0 text-muted-foreground">
            From
          </Label>
          <Select value={accountId} onValueChange={setAccountId}>
            <SelectTrigger id="composer-from" className="h-8 flex-1 border-0 px-0 shadow-none focus-visible:ring-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  <AccountDot account={a} /> {a.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-3 px-4 py-1.5">
          <Label htmlFor="composer-to" className="w-14 shrink-0 text-muted-foreground">
            To
          </Label>
          <Input
            id="composer-to"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="name@example.com"
            autoFocus={!draft.to}
            className="h-8 border-0 px-0 shadow-none focus-visible:ring-0"
            aria-invalid={error === "Add at least one recipient." || undefined}
          />
        </div>
        <div className="flex items-center gap-3 px-4 py-1.5">
          <Label htmlFor="composer-subject" className="w-14 shrink-0 text-muted-foreground">
            Subject
          </Label>
          <Input
            id="composer-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className="h-8 border-0 px-0 shadow-none focus-visible:ring-0"
          />
        </div>
      </div>

      {(aiDrafted || aiBusy) && (
        <div className="flex items-center gap-2 border-b bg-ai-surface px-4 py-1.5" role="status">
          <AiBadge label={aiBusy ? "Rewriting…" : "Written with AI. Review before sending."} />
          {previousHtml !== null && !aiBusy && (
            <Button type="button" size="xs" variant="ghost" className="ml-auto" onClick={undoAssist}>
              <Undo2 /> Undo AI change
            </Button>
          )}
        </div>
      )}

      <RichTextEditor editor={editor} autoFocus={!!draft.to} />

      <div className="space-y-3 border-t px-4 py-3">
        {FOLLOW_UPS_LIVE && (
          <div className="flex flex-wrap items-center gap-2">
            <Switch id="composer-remind" checked={remind} onCheckedChange={setRemind} />
            <Label htmlFor="composer-remind" className="font-normal">
              Remind me if no reply in
            </Label>
            <Select value={remindDays} onValueChange={setRemindDays} disabled={!remind}>
              <SelectTrigger className="h-7 w-24" aria-label="Days before reminder">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[1, 2, 3, 5, 7].map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {d} {d === 1 ? "day" : "days"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex items-center gap-2">
          <div className="flex">
            <Button type="submit" disabled={sending} className="rounded-r-none">
              <Send /> {sending ? "Sending…" : "Send"}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" disabled={sending} className="rounded-l-none border-l border-primary-foreground/20 px-2" aria-label="Schedule send">
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuLabel className="flex items-center gap-1.5">
                  <Clock className="size-3.5" /> Schedule send
                </DropdownMenuLabel>
                {SCHEDULE_PRESETS.map((p) => {
                  return (
                    <DropdownMenuItem key={p.id} onSelect={() => void send(p.resolve(new Date()))}>
                      {p.label}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {aiLive && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" disabled={!!aiBusy}>
                  <Sparkles className="text-ai" /> {aiBusy ? "Working…" : "AI assist"}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {AI_ACTIONS.map((a) => (
                  <DropdownMenuItem key={a.mode} onSelect={() => void assist(a.mode)}>
                    {a.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          <span className="ml-auto hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
            <Kbd>Ctrl</Kbd>
            <Kbd>Enter</Kbd>
          </span>
          <Button type="button" variant="ghost" size="icon" aria-label="Discard draft" onClick={discard}>
            <Trash2 />
          </Button>
        </div>
      </div>
    </form>
  );
}

/** Global composer, opened from anywhere via the UI store. */
export function Composer() {
  const draft = useUiStore((s) => s.composer);
  const closeComposer = useUiStore((s) => s.closeComposer);

  return (
    <Sheet open={!!draft} onOpenChange={(open) => !open && closeComposer()}>
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-xl">
        {draft && (
          <>
            <SheetHeader className="px-4 py-3">
              <SheetTitle>{TITLES[draft.mode]}</SheetTitle>
              <SheetDescription className="sr-only">Write and send an email</SheetDescription>
            </SheetHeader>
            {/* Re-mount when a different draft opens so local state resets. */}
            <ComposerForm key={`${draft.mode}-${draft.threadId}-${draft.body.length}`} draft={draft} onClose={closeComposer} />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
