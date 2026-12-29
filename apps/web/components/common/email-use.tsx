import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { APP_NAME } from "@/lib/config";

/**
 * "How Clearbox uses your email": the short version of the privacy policy, shown before a
 * mailbox is connected and in Settings. Keep it in step with app/privacy/page.tsx.
 */
const POINTS: { title: string; text: string }[] = [
  {
    title: "What we keep",
    text: "Who each email is from and to, its date and labels, and its subject and a short preview, encrypted. Also the categories, action items and meetings we find, encrypted where they quote your mail.",
  },
  {
    title: "What we don't keep",
    text: "Full emails are fetched when you open one and kept encrypted for 15 minutes at most. Attachments are never downloaded.",
  },
  {
    title: "How AI sees it",
    text: "To sort, summarize and draft, the relevant parts of an email go to OpenAI. We ask OpenAI not to store them and never share data with it for training. It may keep requests for up to 30 days to detect abuse.",
  },
  {
    title: "Only for you",
    text: `Your corrections improve sorting for your account only. ${APP_NAME} never sells your email, uses it for ads, or uses it to train AI models.`,
  },
  {
    title: "Yours to take or delete",
    text: "Disconnect a mailbox to delete everything from it. In Settings you can download all your data or delete your account.",
  },
];

export function EmailUsePoints() {
  return (
    <div className="space-y-3 text-sm">
      <dl className="space-y-3">
        {POINTS.map((p) => (
          <div key={p.title}>
            <dt className="font-medium">{p.title}</dt>
            <dd className="mt-0.5 text-muted-foreground">{p.text}</dd>
          </div>
        ))}
      </dl>
      <p>
        <Link href="/privacy" className="font-medium underline underline-offset-4 hover:text-foreground">
          Read the privacy policy
        </Link>
      </p>
    </div>
  );
}

/** Collapsed by default, for the step before a mailbox is connected. */
export function EmailUseDisclosure() {
  return (
    <details className="group mt-3 rounded-xl border bg-card">
      <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-4 py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        How {APP_NAME} uses your email
        <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
      </summary>
      <div className="border-t px-4 py-4">
        <EmailUsePoints />
      </div>
    </details>
  );
}
