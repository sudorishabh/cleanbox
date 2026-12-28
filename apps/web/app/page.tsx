import { AuthGate } from "@/components/auth/auth-gate";
import { RootRedirect } from "@/components/shell/root-redirect";

export default function Home() {
  return (
    <AuthGate>
      <RootRedirect />
    </AuthGate>
  );
}
