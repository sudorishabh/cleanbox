import { APP_NAME } from "@/lib/config";
import { cn } from "@/lib/utils";

/** Clearbox mark: an open tray with one item lifted out of it. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-6", className)}>
      <rect x="2" y="2" width="20" height="20" rx="6" className="fill-primary" />
      <path d="M6.5 12.5h3l1 2h3l1-2h3V16a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 6.5 16z" className="fill-primary-foreground" />
      <rect x="9" y="6.5" width="6" height="1.6" rx=".8" className="fill-primary-foreground/80" />
      <rect x="8" y="9.4" width="8" height="1.6" rx=".8" className="fill-primary-foreground/50" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2 font-semibold tracking-tight", className)}>
      <LogoMark />
      {APP_NAME}
    </span>
  );
}
