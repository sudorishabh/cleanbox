"use client";

import { ChevronDown, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CategoryIcon, TypeChip } from "@/components/common/category-chip";
import type { EmailType, Thread } from "@/lib/types";
import { emailService } from "@/services";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";

const A_TYPE: Record<EmailType, string> = {
  meeting: "a meeting",
  event: "an event",
  task: "a task",
  newsletter: "a newsletter",
  receipt: "a receipt",
  promotion: "a promotion",
  spam: "spam",
};

function learned() {
  toast("Got it, we'll learn from this", {
    icon: <Sparkles className="size-4 text-ai" />,
    description: "Similar emails will be sorted this way from now on.",
  });
}

/** One-click fixes for the AI's type label. */
export function CategoryCorrection({ thread }: { thread: Thread }) {
  const replaceThread = useInboxStore((s) => s.replaceThread);
  const categories = useSettingsStore((s) => s.categories);
  const types = categories.filter((c) => c.kind === "type");
  const autoCategorize = useSettingsStore((s) => s.settings.ai.autoCategorize);
  const type = thread.type;

  async function correct(to: EmailType | null) {
    const updated = await emailService.correctCategory(thread.id, {
      from: { kind: "type", value: type },
      to: { kind: "type", value: to },
    });
    replaceThread(updated);
    learned();
  }

  if (!type) return null;
  // The server says when its classifier wasn't sure; sample data goes by confidence.
  const unsure = autoCategorize && (thread.insights?.unsure ?? (thread.insights?.categoryConfidence ?? 1) < 0.7);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="inline-flex items-center gap-0.5 rounded-md" aria-label="Change type">
            <TypeChip type={type} size="md" />
            <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuItem onSelect={() => correct(null)}>Not {A_TYPE[type]}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>It&apos;s actually…</DropdownMenuLabel>
          {types
            .filter((c) => c.key !== type)
            .sort((a, b) => a.order - b.order)
            .map((c) => (
              <DropdownMenuItem key={c.id} onSelect={() => correct(c.key as EmailType)}>
                <CategoryIcon category={c} />
                {c.name}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {unsure && (
        <span className="inline-flex items-center gap-1 text-xs text-ai-foreground">
          <Sparkles aria-hidden className="size-3.5 text-ai" />
          Is this {A_TYPE[type]}?
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              // Confirming is a correction to the same type: it saves and stops asking.
              replaceThread({ ...thread, insights: thread.insights && { ...thread.insights, categoryConfidence: 1, unsure: false } });
              void correct(type);
            }}
          >
            Yes
          </Button>
          <Button size="xs" variant="ghost" onClick={() => correct(null)}>
            No
          </Button>
        </span>
      )}
    </>
  );
}
