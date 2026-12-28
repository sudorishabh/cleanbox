import Link from "next/link";
import { cn } from "@/lib/utils";

/** Dashboard section: a heading outside the panel, so panels can vary. */
export function Section({
  title,
  href,
  linkLabel,
  aside,
  className,
  children,
}: {
  title: string;
  href?: string;
  linkLabel?: string;
  aside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("flex min-w-0 flex-col", className)} aria-label={title}>
      <div className="mb-2.5 flex items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
        {href && (
          <Link
            href={href}
            className="ml-auto rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {linkLabel ?? "View all"}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}
