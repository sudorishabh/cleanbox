"use client";

import {
  ArrowLeft,
  BellPlus,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Forward,
  MailOpen,
  MoreHorizontal,
  Reply,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Kbd } from "@/components/common/kbd";
import { RecategorizeMenu, SnoozeMenu } from "@/components/inbox/action-menus";
import { forwardDraft, replyDraft } from "@/lib/compose";
import type { Thread } from "@/lib/types";
import { useInboxNavigation } from "@/hooks/use-inbox-navigation";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";

function IconAction({
  label,
  shortcut,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut && <Kbd className="ml-1 border-background/20 bg-background/10 text-background">{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

const FOLLOW_UP_DAYS = [1, 3, 5, 7];

export function ThreadToolbar({ thread }: { thread: Thread }) {
  const actions = useThreadActions();
  const { move, advanceAfter, close } = useInboxNavigation();
  const openComposer = useUiStore((s) => s.openComposer);
  const defaultDays = useSettingsStore((s) => s.settings.defaultFollowUpDays);
  const ids = [thread.id];
  const leaving = (fn: () => void) => () => {
    advanceAfter(ids);
    fn();
  };

  return (
    <div role="toolbar" aria-label="Email actions" className="flex h-11 shrink-0 items-center gap-0.5 border-b px-2">
      <Button variant="ghost" size="icon-sm" aria-label="Back to list" className="md:hidden" onClick={close}>
        <ArrowLeft />
      </Button>
      <IconAction label="Reply" shortcut="R" onClick={() => openComposer(replyDraft(thread))}>
        <Reply />
      </IconAction>
      <IconAction label="Forward" onClick={() => openComposer(forwardDraft(thread))}>
        <Forward />
      </IconAction>
      <IconAction label="Mark done" shortcut="E" onClick={leaving(() => actions.markDone(ids))}>
        <CircleCheck />
      </IconAction>
      <SnoozeMenu size="icon-sm" label="Snooze or remind me" onSnooze={(until) => { advanceAfter(ids); void actions.snooze(ids, until); }} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Set follow-up">
            <BellPlus />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel>Remind me if no reply in…</DropdownMenuLabel>
          {FOLLOW_UP_DAYS.map((d) => (
            <DropdownMenuItem key={d} onSelect={() => actions.setFollowUp(thread.id, d)}>
              {d} {d === 1 ? "day" : "days"}
              {d === defaultDays && <span className="ml-auto text-xs text-muted-foreground">Default</span>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <RecategorizeMenu
        size="icon-sm"
        onStatus={(s) => actions.setStatus(ids, s)}
        onType={(t) => actions.setType(ids, t)}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More actions">
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => actions.markUnread(ids, true)}>
            <MailOpen /> Mark unread
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={leaving(() => actions.markSpam(ids))}>
            <ShieldAlert /> Mark as spam
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="ml-auto flex items-center">
        <IconAction label="Previous email" shortcut="K" onClick={() => move(-1)}>
          <ChevronUp />
        </IconAction>
        <IconAction label="Next email" shortcut="J" onClick={() => move(1)}>
          <ChevronDown />
        </IconAction>
      </div>
    </div>
  );
}
