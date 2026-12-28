import { Suspense } from "react";
import type { Metadata } from "next";
import { ListSkeleton } from "@/components/common/states";
import { InboxView } from "@/components/inbox/inbox-view";

export const metadata: Metadata = { title: "Inbox" };

export default function InboxLayout({ children }: { children: React.ReactNode }) {
  return (
    // Filters and the open thread come from the URL, so the view renders on the client.
    <Suspense fallback={<ListSkeleton label="Loading inbox" />}>
      <InboxView>{children}</InboxView>
    </Suspense>
  );
}
