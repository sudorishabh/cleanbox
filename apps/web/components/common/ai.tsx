import { Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The single AI indicator. Everything machine-generated is marked with this
 * sparkle, in violet, which no category uses.
 */
export function AiBadge({ label = "AI", className }: { label?: string | null; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium text-ai-foreground", className)}>
      <Sparkles aria-hidden className="size-3.5 text-ai" />
      {label && <span>{label}</span>}
    </span>
  );
}

/** A tinted container for AI-generated content. */
export function AiSurface({
  title,
  actions,
  children,
  className,
}: {
  title?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-ai-border bg-ai-surface", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 px-3.5 pt-3">
          <AiBadge label={null} className="gap-1.5" />
          <div className="mr-auto text-xs font-medium text-ai-foreground">{title}</div>
          {actions}
        </header>
      )}
      <div className="px-3.5 pt-2 pb-3.5">{children}</div>
    </section>
  );
}
