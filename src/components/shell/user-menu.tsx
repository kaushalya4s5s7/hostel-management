"use client";

import { ChevronDown, CircleUserRound, LogOut, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { DropdownMenu } from "radix-ui";
import { cn } from "@/lib/utils";
import { useSignOut } from "./use-sign-out";

const ITEM =
  "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md px-3 text-sm outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground";

/** The signed-in user's menu (Radix DropdownMenu: arrow keys, Escape, focus return). */
export function UserMenu({ name, email }: { name: string; email: string }) {
  const { signOut, signingOut } = useSignOut();

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={`${name}, account menu`}
        className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm hover:bg-muted aria-expanded:bg-muted"
      >
        <CircleUserRound aria-hidden="true" className="size-5 text-muted-foreground" />
        <span className="max-w-40 truncate max-md:sr-only">{name}</span>
        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground max-md:hidden" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 w-64 max-w-[calc(100vw-1rem)] rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <DropdownMenu.Label className="px-3 py-2">
            <span className="block truncate font-medium">{name}</span>
            <span className="block truncate text-sm text-muted-foreground">{email}</span>
          </DropdownMenu.Label>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item asChild className={ITEM}>
            <Link href="/account/security">
              <ShieldCheck aria-hidden="true" className="size-4" />
              Account security
            </Link>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={cn(ITEM, "text-destructive data-[highlighted]:text-destructive")}
            disabled={signingOut}
            onSelect={(event) => {
              event.preventDefault();
              void signOut();
            }}
          >
            <LogOut aria-hidden="true" className="size-4" />
            {signingOut ? "Signing out…" : "Sign out"}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
