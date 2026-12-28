"use client";

import { useState } from "react";
import { FileText } from "lucide-react";
import { PersonAvatar } from "@/components/common/person-avatar";
import { formatFullTime } from "@/lib/dates";
import type { EmailMessage } from "@/lib/types";

function size(bytes: number) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

/** One message in the thread. Older messages start collapsed to a single line. */
export function MessageItem({ message, defaultOpen }: { message: EmailMessage; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const from = message.isFromMe ? "You" : message.from.name;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-accent/60"
        aria-expanded={false}
      >
        <PersonAvatar person={message.from} className="size-7 text-[11px]" />
        <span className="w-28 shrink-0 truncate text-sm font-medium">{from}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {message.bodyText.replace(/\s+/g, " ")}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{formatFullTime(message.sentAt)}</span>
      </button>
    );
  }

  return (
    <article className="rounded-lg px-3 py-3">
      <header className="flex items-start gap-3">
        <PersonAvatar person={message.from} />
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <span className="font-medium">{from}</span>{" "}
            <span className="text-muted-foreground">&lt;{message.from.email}&gt;</span>
          </p>
          <p className="truncate text-xs text-muted-foreground">
            To {message.to.map((p) => p.name).join(", ") || "you"}
            {message.cc?.length ? ` · Cc ${message.cc.map((p) => p.name).join(", ")}` : ""}
          </p>
        </div>
        <time dateTime={message.sentAt} className="shrink-0 text-xs text-muted-foreground">
          {formatFullTime(message.sentAt)}
        </time>
      </header>
      <div className="mt-3 max-w-[68ch] space-y-3 pl-11 font-serif text-[16px] leading-[1.65]">
        {message.bodyText.split(/\n{2,}/).map((paragraph, i) => (
          <p key={i} className="whitespace-pre-line">
            {paragraph}
          </p>
        ))}
      </div>
      {message.attachments.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2 pl-11" aria-label="Attachments">
          {message.attachments.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-left text-xs hover:bg-accent"
              >
                <FileText aria-hidden className="size-4 text-muted-foreground" />
                <span className="max-w-48 truncate font-medium">{a.filename}</span>
                <span className="text-muted-foreground">{size(a.sizeBytes)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
