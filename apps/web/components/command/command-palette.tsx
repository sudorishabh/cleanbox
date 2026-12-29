"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { defaultFilter } from "cmdk";
import { useTheme } from "next-themes";
import { Keyboard, Moon, PenSquare, Search, Sparkles, Star } from "lucide-react";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { AccountDot } from "@/components/common/account-dot";
import { CategoryIcon } from "@/components/common/category-chip";
import { FilterSummary } from "@/components/common/filter-summary";
import { PRIMARY_NAV, SETTINGS_NAV } from "@/components/shell/nav-items";
import { filterToSearchParams, isEmptyFilter } from "@/lib/filters";
import type { Thread, ThreadFilter } from "@/lib/types";
import { emailService } from "@/services";
import { useSettingsStore } from "@/stores/settings-store";
import { useUiStore } from "@/stores/ui-store";

/** cmdk value for the natural-language search row; the custom filter always keeps it visible. */
const NL_SEARCH_VALUE = "__natural-language-search__";

/**
 * Debounced natural-language parse so the user sees chips before searching. With real mail
 * each parse is a model call, so it waits for a pause in typing.
 */
function useParsedSearch(text: string) {
  const [result, setResult] = useState<{ text: string; filter: ThreadFilter } | null>(null);
  useEffect(() => {
    const trimmed = text.trim();
    if (trimmed.length < 3) return;
    const id = setTimeout(() => {
      void emailService.parseSearch(trimmed).then((filter) => setResult({ text: trimmed, filter }));
    }, 600);
    return () => clearTimeout(id);
  }, [text]);
  const trimmed = text.trim();
  return {
    filter: result?.text === trimmed ? result.filter : null,
    parsing: trimmed.length >= 3 && result?.text !== trimmed,
  };
}

export function CommandPalette() {
  const router = useRouter();
  const open = useUiStore((s) => s.commandOpen);
  const setOpen = useUiStore((s) => s.setCommandOpen);
  const openComposer = useUiStore((s) => s.openComposer);
  const setShortcutsOpen = useUiStore((s) => s.setShortcutsOpen);
  const categories = useSettingsStore((s) => s.categories);
  const { resolvedTheme, setTheme } = useTheme();
  const [text, setText] = useState("");
  const [threads, setThreads] = useState<Thread[]>([]);
  const parsed = useParsedSearch(text);

  // Load recent threads once the palette opens, for "jump to email".
  useEffect(() => {
    if (!open) return;
    void emailService.getThreads({}).then((page) => setThreads(page.threads));
  }, [open]);

  const close = () => {
    setOpen(false);
    setText("");
  };
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  const searchInbox = (filter: ThreadFilter) => {
    const qs = filterToSearchParams(filter).toString();
    router.push(`/inbox${qs ? `?${qs}` : ""}`);
  };

  const statusCats = categories.filter((c) => c.kind === "status").sort((a, b) => a.order - b.order);
  const typeCats = categories.filter((c) => c.kind === "type").sort((a, b) => a.order - b.order);
  const trimmed = text.trim();

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => (o ? setOpen(true) : close())}
      title="Search and commands"
      description="Search your email in plain language, jump to a view or run an action."
      className="sm:max-w-xl"
    >
      <Command
        loop
        // The "Search for …" row always matches; everything else uses cmdk's fuzzy scoring.
        filter={(value, search, keywords) =>
          value === NL_SEARCH_VALUE ? 1 : defaultFilter(value, search, keywords)
        }
      >
        <CommandInput
          value={text}
          onValueChange={setText}
          placeholder="Search or ask, e.g. “meetings that need a reply”"
        />
        <CommandList className="max-h-[60vh]">
          <CommandEmpty>No matching commands.</CommandEmpty>

          {trimmed && (
            <CommandGroup heading="Search">
              <CommandItem
                value={NL_SEARCH_VALUE}
                onSelect={run(() => searchInbox(parsed.filter ?? { query: trimmed }))}
                className="flex-col items-start gap-1.5 [&>svg:last-child]:hidden"
              >
                <span className="flex items-center gap-2">
                  <Sparkles className="text-ai" />
                  Search for “{trimmed}”
                </span>
                <div className="pl-6 text-xs text-muted-foreground empty:hidden" aria-live="polite">
                  {parsed.parsing && "Understanding your search…"}
                  {parsed.filter && !isEmptyFilter(parsed.filter) && <FilterSummary filter={parsed.filter} />}
                </div>
              </CommandItem>
            </CommandGroup>
          )}

          {threads.length > 0 && trimmed && (
            <CommandGroup heading="Emails">
              {threads.slice(0, 80).map((t) => (
                <CommandItem
                  key={t.id}
                  value={`${t.subject} ${t.participants.map((p) => p.name).join(" ")} ${t.id}`}
                  onSelect={run(() => router.push(`/inbox/${t.id}`))}
                >
                  <AccountDot accountId={t.accountId} />
                  <span className="truncate">{t.subject}</span>
                  <span className="ml-auto max-w-40 shrink-0 truncate text-xs text-muted-foreground">
                    {t.participants[0]?.name}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}

          <CommandGroup heading="Go to">
            {[...PRIMARY_NAV, SETTINGS_NAV].map((item) => (
              <CommandItem key={item.href} value={`go ${item.label}`} onSelect={run(() => router.push(item.href))}>
                <item.icon />
                {item.label}
                <CommandShortcut>{item.shortcut}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>

          <CommandGroup heading="Views">
            {statusCats.map((c) => (
              <CommandItem key={c.id} value={`view ${c.name}`} onSelect={run(() => router.push(`/inbox?status=${c.key}`))}>
                <CategoryIcon category={c} />
                {c.name}
              </CommandItem>
            ))}
            {typeCats.map((c) => (
              <CommandItem key={c.id} value={`view ${c.name}`} onSelect={run(() => router.push(`/inbox?type=${c.key}`))}>
                <CategoryIcon category={c} />
                {c.name}
              </CommandItem>
            ))}
            <CommandItem value="view vip senders" onSelect={run(() => router.push("/inbox?vip=1"))}>
              <Star />
              VIP senders
            </CommandItem>
          </CommandGroup>

          <CommandSeparator />
          <CommandGroup heading="Actions">
            <CommandItem value="compose new email" onSelect={run(() => openComposer({ mode: "new" }))}>
              <PenSquare />
              Compose new email
              <CommandShortcut>C</CommandShortcut>
            </CommandItem>
            <CommandItem value="open inbox mail" onSelect={run(() => router.push("/inbox"))}>
              <Search />
              Open inbox
            </CommandItem>
            <CommandItem
              value="toggle dark mode theme"
              onSelect={run(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"))}
            >
              <Moon />
              Switch to {resolvedTheme === "dark" ? "light" : "dark"} mode
            </CommandItem>
            <CommandItem value="keyboard shortcuts help" onSelect={run(() => setShortcutsOpen(true))}>
              <Keyboard />
              Keyboard shortcuts
              <CommandShortcut>?</CommandShortcut>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
