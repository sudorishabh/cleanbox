"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { accountService } from "@/services";
import { LogoMark } from "./logo";

/** Sends first-time visitors to onboarding and everyone else to the dashboard. */
export function RootRedirect() {
  const router = useRouter();
  useEffect(() => {
    void accountService.list().then((accounts) => {
      router.replace(accounts.length ? "/dashboard" : "/onboarding");
    });
  }, [router]);
  return (
    <div role="status" aria-label="Loading" className="flex min-h-svh items-center justify-center">
      <LogoMark className="size-8 animate-pulse" />
    </div>
  );
}
