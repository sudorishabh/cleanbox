import { FlaskConical } from "lucide-react";
import { USE_MOCK } from "@/lib/env";
import { SAMPLE_MAIL } from "@/services";

/** Says plainly that the mail on screen is sample data, so nobody mistakes it for their own. */
export function DemoDataBanner() {
  if (!SAMPLE_MAIL) return null;
  return (
    <div
      role="note"
      aria-label="Demo data"
      className="flex items-center gap-2 border-b bg-muted/60 px-4 py-1.5 text-xs text-muted-foreground"
    >
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      <p>
        <span className="font-medium text-foreground">Demo data.</span>{" "}
        {USE_MOCK
          ? "The emails, people and suggestions here are samples, not a real mailbox."
          : "You're signed in, but mailboxes aren't connected yet, so the emails here are samples."}
      </p>
    </div>
  );
}
