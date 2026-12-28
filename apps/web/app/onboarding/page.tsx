import { Suspense } from "react";
import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/auth-gate";
import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";

export const metadata: Metadata = { title: "Get started" };

export default function OnboardingPage() {
  return (
    <AuthGate>
      <Suspense>
        <OnboardingFlow />
      </Suspense>
    </AuthGate>
  );
}
