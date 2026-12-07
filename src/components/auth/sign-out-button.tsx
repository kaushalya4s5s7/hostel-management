"use client";

import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSignOut } from "./use-sign-out";

/**
 * The one sign-out button (account security, portal profile; the shell's user menu uses the
 * same hook): deletes this session on the server, then `/sign-in?notice=signed-out`.
 */
export function SignOutButton({ className }: { className?: string }) {
  const { signOut, signingOut } = useSignOut();
  return (
    <Button
      type="button"
      variant="outline"
      className={className}
      disabled={signingOut}
      aria-disabled={signingOut}
      onClick={() => void signOut()}
    >
      <LogOut aria-hidden="true" />
      {signingOut ? "Signing out…" : "Sign out"}
    </Button>
  );
}
