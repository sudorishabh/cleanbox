"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { CategoryBadge } from "@/components/common/category-chip";
import { IconByName } from "@/components/common/icon-by-name";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CATEGORY_ICONS, COLOR_CLASSES } from "@/lib/categories";
import { CATEGORY_COLORS, type Category, type CategoryColor } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";
import { SettingsSection, panel } from "./settings-section";

/** One popover for both color and icon; statuses use a dot, so they skip the icon grid. */
function AppearancePicker({ category, onChange }: { category: Category; onChange(patch: Partial<Category>): void }) {
  const colors = COLOR_CLASSES[category.color];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Change color${category.kind === "status" ? "" : " and icon"} for ${category.name}`}
          className={cn("flex size-8 shrink-0 items-center justify-center rounded-md border", colors.soft, colors.border)}
        >
          {category.kind === "status" ? (
            <span className={cn("size-2.5 rounded-full", colors.dot)} />
          ) : (
            <IconByName name={category.icon} className={cn("size-4", colors.text)} />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-3">
        <fieldset>
          <legend className="mb-2 text-xs font-medium text-muted-foreground">Color</legend>
          <div className="grid grid-cols-7 gap-1.5">
            {CATEGORY_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={c}
                aria-pressed={c === category.color}
                onClick={() => onChange({ color: c as CategoryColor })}
                className={cn(
                  "size-6 rounded-full ring-offset-2 ring-offset-popover",
                  COLOR_CLASSES[c as CategoryColor].dot,
                  c === category.color && "ring-2 ring-foreground",
                )}
              />
            ))}
          </div>
        </fieldset>
        {category.kind !== "status" && (
          <fieldset>
            <legend className="mb-2 text-xs font-medium text-muted-foreground">Icon</legend>
            <div className="grid grid-cols-7 gap-1">
              {Object.keys(CATEGORY_ICONS).map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-label={name.replace("-", " ")}
                  aria-pressed={name === category.icon}
                  onClick={() => onChange({ icon: name })}
                  className={cn(
                    "flex size-7 items-center justify-center rounded-md hover:bg-muted",
                    name === category.icon && "bg-muted ring-1 ring-border",
                  )}
                >
                  <IconByName name={name} className="size-4" />
                </button>
              ))}
            </div>
          </fieldset>
        )}
      </PopoverContent>
    </Popover>
  );
}

function CategoryRow({
  category,
  onChange,
  onDelete,
}: {
  category: Category;
  onChange(patch: Partial<Category>): void;
  onDelete?: () => void;
}) {
  const [name, setName] = useState(category.name);
  const commit = () => {
    const trimmed = name.trim();
    if (!trimmed) setName(category.name);
    else if (trimmed !== category.name) onChange({ name: trimmed });
  };
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <AppearancePicker category={category} onChange={onChange} />
      <Input
        aria-label={`Name for ${category.name}`}
        value={name}
        maxLength={28}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="h-8 max-w-56 border-transparent bg-transparent shadow-none hover:border-input focus-visible:border-input dark:bg-transparent"
      />
      <span className="ml-auto hidden sm:block">
        <CategoryBadge category={category} />
      </span>
      {onDelete ? (
        <Button variant="ghost" size="icon-sm" aria-label={`Delete ${category.name}`} onClick={onDelete}>
          <Trash2 />
        </Button>
      ) : (
        <span className="size-8 shrink-0" aria-hidden />
      )}
    </li>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium text-muted-foreground">{title}</h3>
      <ul className={panel}>{children}</ul>
    </div>
  );
}

export function CategoriesSettings() {
  const categories = useSettingsStore((s) => s.categories);
  const setCategories = useSettingsStore((s) => s.setCategories);
  const [newLabel, setNewLabel] = useState("");

  const update = (id: string, patch: Partial<Category>) =>
    void setCategories(categories.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const byKind = (kind: Category["kind"]) =>
    categories.filter((c) => c.kind === kind).sort((a, b) => a.order - b.order);
  const labels = byKind("label");

  function addLabel(e: React.FormEvent) {
    e.preventDefault();
    const name = newLabel.trim();
    if (!name) return;
    if (labels.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      toast.error(`You already have a label called ${name}`);
      return;
    }
    const key = `lbl-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${labels.length}`;
    const palette = CATEGORY_COLORS.filter((c) => c !== "zinc");
    void setCategories([
      ...categories,
      {
        id: `label:${key}`,
        kind: "label",
        key,
        name,
        color: palette[labels.length % palette.length],
        icon: "tag",
        system: false,
        order: labels.length,
      },
    ]);
    setNewLabel("");
    toast.success(`Added ${name}`);
  }

  function removeLabel(label: Category) {
    const before = categories;
    void setCategories(categories.filter((c) => c.id !== label.id));
    toast.success(`Deleted ${label.name}`, {
      description: "Emails keep their other categories.",
      action: { label: "Undo", onClick: () => void setCategories(before) },
    });
  }

  return (
    <SettingsSection
      id="categories"
      title="Categories"
      description="Rename or recolor any category. Changes show up everywhere right away."
    >
      <div className="space-y-6">
        <Group title="Action status">
          {byKind("status").map((c) => (
            <CategoryRow key={c.id} category={c} onChange={(p) => update(c.id, p)} />
          ))}
        </Group>
        <Group title="Type">
          {byKind("type").map((c) => (
            <CategoryRow key={c.id} category={c} onChange={(p) => update(c.id, p)} />
          ))}
        </Group>
        <Group title="Your labels">
          {labels.map((c) => (
            <CategoryRow key={c.id} category={c} onChange={(p) => update(c.id, p)} onDelete={() => removeLabel(c)} />
          ))}
          <li className="px-4 py-2.5">
            <form onSubmit={addLabel} className="flex items-center gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-dashed text-muted-foreground">
                <Plus className="size-4" />
              </span>
              <Input
                aria-label="New label name"
                placeholder="New label, e.g. Side project"
                value={newLabel}
                maxLength={28}
                onChange={(e) => setNewLabel(e.target.value)}
                className="h-8 max-w-56"
              />
              <Button type="submit" size="sm" variant="outline" disabled={!newLabel.trim()}>
                Add label
              </Button>
            </form>
          </li>
        </Group>
      </div>
    </SettingsSection>
  );
}
