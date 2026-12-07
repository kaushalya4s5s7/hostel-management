"use client";

import { LogOut } from "lucide-react";
import { useSignOut } from "@/components/auth/use-sign-out";
import { cn } from "@/lib/utils";

/**
 * The visible Sign out button at the top right of the staff and portal headers (brand-jostel
 * AC8): icon and text from 640 px, the icon alone (with its accessible name) below. The user menu
 * keeps its own entry. Always at least 44 px square.
 */
export function HeaderSignOut({ className, always }: { className?: string; always?: boolean }) {
  const { signOut, signingOut } = useSignOut();
  return (
    <button
      type="button"
      onClick={() => void signOut()}
      disabled={signingOut}
      aria-disabled={signingOut}
      aria-label={always ? undefined : "Sign out"}
      className={cn(
        "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-3 text-sm font-medium transition-colors duration-150 hover:bg-muted disabled:opacity-60",
        className,
      )}
    >
      <LogOut aria-hidden="true" className="size-[18px] shrink-0" />
      <span
        className={always ? undefined : "hidden sm:inline"}
        aria-hidden={always ? undefined : true}
      >
        {signingOut ? "Signing out…" : "Sign out"}
      </span>
    </button>
  );
}
