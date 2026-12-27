"use client";

import { useEffect } from "react";
import { useParams } from "next/navigation";
import { useInboxStore } from "@/stores/inbox-store";

/** Placeholder: the full email detail view lands in the next step. */
export function ReadingPane() {
  const { threadId } = useParams<{ threadId: string }>();
  const openThread = useInboxStore((s) => s.openThread);
  const thread = useInboxStore((s) => s.activeThread);
  useEffect(() => {
    void openThread(threadId);
  }, [threadId, openThread]);
  return <div className="p-6 text-sm">{thread?.subject}</div>;
}
