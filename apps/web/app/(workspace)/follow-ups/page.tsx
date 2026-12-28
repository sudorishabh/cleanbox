import type { Metadata } from "next";
import { FollowUpBoard } from "@/components/follow-ups/follow-up-board";

export const metadata: Metadata = { title: "Follow-ups" };

export default function FollowUpsPage() {
  return <FollowUpBoard />;
}
