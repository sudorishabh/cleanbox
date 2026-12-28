"use client";

import { X } from "lucide-react";
import { COLOR_CLASSES } from "@/lib/categories";
import type { ActionStatus, Category, EmailType } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useCategory } from "@/stores/settings-store";
import { IconByName } from "./icon-by-name";

type ChipSize = "sm" | "md";

interface ChipProps {
  size?: ChipSize;
  className?: string;
  /** Renders a remove button, used by filter chips. */
  onRemove?: () => void;
}

const SIZE: Record<ChipSize, string> = {
  sm: "h-5 gap-1 px-1.5 text-[11px]",
  md: "h-6 gap-1.5 px-2 text-xs",
};

/** Renders any category with its one color and icon. */
export function CategoryBadge({ category, size = "sm", className, onRemove }: ChipProps & { category: Category }) {
  const colors = COLOR_CLASSES[category.color];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md font-medium whitespace-nowrap",
        SIZE[size],
        colors.soft,
        colors.text,
        className,
      )}
    >
      {category.kind === "status" ? (
        <span aria-hidden className={cn("size-1.5 rounded-full", colors.dot)} />
      ) : (
        <IconByName name={category.icon} aria-hidden className={size === "sm" ? "size-3" : "size-3.5"} />
      )}
      {category.name}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${category.name} filter`}
          className="-mr-0.5 ml-0.5 rounded-sm opacity-70 hover:opacity-100 focus-visible:opacity-100"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** Status chip: colored dot + label. */
export function StatusChip({ status, ...props }: ChipProps & { status: ActionStatus }) {
  return <CategoryBadge category={useCategory("status", status)} {...props} />;
}

/** Type chip: icon + label. */
export function TypeChip({ type, ...props }: ChipProps & { type: EmailType }) {
  return <CategoryBadge category={useCategory("type", type)} {...props} />;
}

export function LabelChip({ labelId, ...props }: ChipProps & { labelId: string }) {
  const label = useCategory("label", labelId);
  return label ? <CategoryBadge category={label} {...props} /> : null;
}

/** Icon-only rendering, e.g. for sidebar items and calendar blocks. */
export function CategoryIcon({ category, className }: { category: Category; className?: string }) {
  return (
    <IconByName
      name={category.icon}
      aria-hidden
      className={cn("size-4", COLOR_CLASSES[category.color].text, className)}
    />
  );
}
