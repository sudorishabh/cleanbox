"use client";

import { Inbox, Paperclip, Star, Zap, type LucideIcon } from "lucide-react";
import { AccountDot } from "@/components/common/account-dot";
import { CategoryIcon } from "@/components/common/category-chip";
import { ACTION_STATUSES, EMAIL_TYPES, type Category, type ThreadFilter } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAccountStore } from "@/stores/account-store";
import { useInboxStore } from "@/stores/inbox-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useInboxFilter } from "@/hooks/use-inbox-filter";

function SidebarItem({
  label,
  count,
  active,
  onClick,
  icon,
  muted,
}: {
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground",
          active && "bg-sidebar-accent font-medium text-sidebar-foreground",
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && count > 0 && (
          <span className={cn("text-xs tabular-nums text-muted-foreground", !muted && active && "text-foreground")}>
            {count}
          </span>
        )}
      </button>
    </li>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h2 className="mb-1 px-2 text-xs font-medium text-muted-foreground">{title}</h2>
      <ul className="space-y-px">{children}</ul>
    </section>
  );
}

function Glyph({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon aria-hidden className="size-4 text-muted-foreground" />;
}

/** Selecting an item replaces the value in its own dimension and keeps the others. */
function single<T>(current: T[] | undefined, value: T): T[] | undefined {
  return current?.length === 1 && current[0] === value ? undefined : [value];
}

export function FilterSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { filter, setFilter } = useInboxFilter();
  const counts = useInboxStore((s) => s.counts);
  const accounts = useAccountStore((s) => s.accounts);
  const categories = useSettingsStore((s) => s.categories);

  const byKind = (kind: Category["kind"]) =>
    categories.filter((c) => c.kind === kind).sort((a, b) => a.order - b.order);
  const statusCats = byKind("status").filter((c) => (ACTION_STATUSES as readonly string[]).includes(c.key));
  const typeCats = byKind("type").filter((c) => (EMAIL_TYPES as readonly string[]).includes(c.key));
  const labelCats = byKind("label");

  const go = (next: ThreadFilter) => {
    setFilter(next);
    onNavigate?.();
  };
  const noFilter = Object.keys(filter).length === 0;

  return (
    <div className="h-full overflow-y-auto px-2 py-3">
      <Section title="Accounts">
        <SidebarItem
          label="All inboxes"
          icon={<Glyph icon={Inbox} />}
          count={counts?.total}
          active={noFilter}
          onClick={() => go({})}
        />
        {accounts.map((a) => (
          <SidebarItem
            key={a.id}
            label={a.displayName}
            icon={<AccountDot account={a} />}
            count={counts?.byAccount[a.id]}
            active={filter.accountIds?.length === 1 && filter.accountIds[0] === a.id}
            onClick={() => go({ ...filter, accountIds: single(filter.accountIds, a.id) })}
          />
        ))}
      </Section>

      <Section title="What I need to do">
        {statusCats.map((c) => (
          <SidebarItem
            key={c.id}
            label={c.name}
            icon={<CategoryIcon category={c} />}
            count={counts?.byStatus[c.key as keyof typeof counts.byStatus]}
            muted={c.key === "done"}
            active={filter.statuses?.length === 1 && filter.statuses[0] === c.key}
            onClick={() =>
              go({ ...filter, statuses: single(filter.statuses, c.key as (typeof ACTION_STATUSES)[number]) })
            }
          />
        ))}
      </Section>

      <Section title="What it is">
        {typeCats.map((c) => (
          <SidebarItem
            key={c.id}
            label={c.name}
            icon={<CategoryIcon category={c} />}
            count={counts?.byType[c.key as keyof typeof counts.byType]}
            active={filter.types?.length === 1 && filter.types[0] === c.key}
            onClick={() => go({ ...filter, types: single(filter.types, c.key as (typeof EMAIL_TYPES)[number]) })}
          />
        ))}
      </Section>

      {labelCats.length > 0 && (
        <Section title="Labels">
          {labelCats.map((c) => (
            <SidebarItem
              key={c.id}
              label={c.name}
              icon={<CategoryIcon category={c} />}
              count={counts?.byLabel[c.key]}
              active={filter.labelIds?.length === 1 && filter.labelIds[0] === c.key}
              onClick={() => go({ ...filter, labelIds: single(filter.labelIds, c.key) })}
            />
          ))}
        </Section>
      )}

      <Section title="Quick filters">
        <SidebarItem
          label="VIP senders"
          icon={<Star aria-hidden className="size-4 text-amber-500" />}
          count={counts?.vip}
          active={!!filter.vipOnly}
          onClick={() => go({ ...filter, vipOnly: filter.vipOnly ? undefined : true })}
        />
        <SidebarItem
          label="Unread"
          icon={<span aria-hidden className="size-2 rounded-full bg-primary" />}
          count={counts?.unread}
          active={!!filter.unreadOnly}
          onClick={() => go({ ...filter, unreadOnly: filter.unreadOnly ? undefined : true })}
        />
        <SidebarItem
          label="High priority"
          icon={<Zap aria-hidden className="size-4 text-rose-500" />}
          active={filter.priorities?.length === 1 && filter.priorities[0] === "high"}
          onClick={() => go({ ...filter, priorities: single(filter.priorities, "high") })}
        />
        <SidebarItem
          label="Has attachment"
          icon={<Glyph icon={Paperclip} />}
          active={!!filter.hasAttachment}
          onClick={() => go({ ...filter, hasAttachment: filter.hasAttachment ? undefined : true })}
        />
      </Section>
    </div>
  );
}
