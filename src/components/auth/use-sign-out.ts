"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "@/components/ui/toast";

/**
 * Sign-out through Better Auth's endpoint, which deletes the session; then to the sign-in page
 * with "You have been signed out" (`?notice=signed-out`), replacing the history entry. Dynamic pages aren't kept in the router cache (staleTime 0), so
 * going back asks the server again and lands on sign-in.
 */
export function useSignOut(): { signOut: () => Promise<void>; signingOut: boolean } {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(String(response.status));
      router.replace("/sign-in?notice=signed-out");
    } catch {
      setSigningOut(false);
      toast({
        title: "You are still signed in",
        description: "Signing out failed. Try again.",
        variant: "error",
      });
    }
  }

  return { signOut, signingOut };
}
