import { Mail } from "lucide-react";
import { EmptyState } from "@/components/common/states";

export default function InboxPage() {
  return (
    <EmptyState
      className="flex-1"
      icon={Mail}
      title="Pick an email to read"
      description="Use J and K to move through the list and Enter to open."
    />
  );
}
