"use client";

import { useEffect, useState } from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useInboxFilter } from "@/hooks/use-inbox-filter";
import { useInboxStore } from "@/stores/inbox-store";
import { FilterSidebar } from "./filter-sidebar";
import { InboxHotkeys } from "./inbox-hotkeys";
import { ListToolbar } from "./list-toolbar";
import { ThreadList } from "./thread-list";

/**
 * Three panes on desktop (views | list | reading pane). Below lg the views
 * sidebar becomes a drawer; below md the reading pane goes full screen.
 */
export function InboxView({ children }: { children: React.ReactNode }) {
  const { filter, query, threadId } = useInboxFilter();
  const loadThreads = useInboxStore((s) => s.loadThreads);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    void loadThreads(filter);
    // `query` is the stable serialisation of `filter`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, loadThreads]);

  return (
    <div className="flex min-h-0 flex-1">
      <InboxHotkeys />
      <aside aria-label="Inbox views" className="hidden w-60 shrink-0 border-r bg-sidebar lg:block">
        <FilterSidebar />
      </aside>
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent side="left" className="w-72 bg-sidebar p-0">
          <SheetTitle className="sr-only">Inbox views</SheetTitle>
          <FilterSidebar onNavigate={() => setDrawerOpen(false)} />
        </SheetContent>
      </Sheet>

      <section
        aria-label="Email list"
        className={cn(
          "min-w-0 flex-col border-r md:flex md:w-[380px] md:shrink-0 xl:w-[440px]",
          threadId ? "hidden" : "flex flex-1 md:flex-none",
        )}
      >
        <ListToolbar onOpenFilters={() => setDrawerOpen(true)} />
        <ThreadList />
      </section>

      <section
        aria-label="Reading pane"
        className={cn("min-w-0 flex-1 flex-col md:flex", threadId ? "flex" : "hidden")}
      >
        {children}
      </section>
    </div>
  );
}
