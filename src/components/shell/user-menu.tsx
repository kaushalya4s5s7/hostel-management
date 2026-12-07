"use client";

import { ChevronsUpDown, CircleUserRound, LogOut, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { DropdownMenu } from "radix-ui";
import { cn } from "@/lib/utils";
import { useSignOut } from "@/components/auth/use-sign-out";

const ITEM =
  "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl px-3 text-sm outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground";

/** The signed-in user's menu (Radix DropdownMenu: arrow keys, Escape, focus return). */
export function UserMenu({
  name,
  email,
  links = [],
  variant = "bar",
}: {
  name: string;
  email: string;
  /** Extra organisation links (Plan and usage, Help), already filtered by permission. */
  links?: readonly { label: string; href: string }[];
  /** "sidebar": a full-width row at the foot of the sidebar, opening upwards. */
  variant?: "bar" | "sidebar";
}) {
  const { signOut, signingOut } = useSignOut();

  // Non-modal: a modal menu hides the page with aria-hidden while its links stay focusable
  // (axe aria-hidden-focus); arrow keys, Escape and focus return still work.
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        // The sidebar trigger shows the name: its accessible name comes from its content (an
        // aria-label beside visible text fails WCAG 2.5.3 once the avatar letter is counted).
        aria-label={variant === "sidebar" ? undefined : `${name}, account menu`}
        className={cn(
          "flex min-h-11 items-center gap-2.5 text-sm transition-colors duration-150 hover:bg-muted aria-expanded:bg-muted",
          variant === "sidebar"
            ? "w-full rounded-full px-1.5 text-left"
            : "min-w-11 justify-center rounded-full px-2",
        )}
      >
        {variant === "sidebar" ? (
          <>
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent font-heading text-sm font-semibold text-accent-foreground"
            >
              {name.trim().charAt(0).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 truncate">
              {name}
              <span className="sr-only">, account menu</span>
            </span>
            <ChevronsUpDown aria-hidden="true" className="mr-1.5 size-4 text-muted-foreground" />
          </>
        ) : (
          <CircleUserRound aria-hidden="true" className="size-6 text-muted-foreground" />
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={variant === "sidebar" ? "start" : "end"}
          side={variant === "sidebar" ? "top" : "bottom"}
          sideOffset={6}
          collisionPadding={8}
          className="z-50 w-64 max-w-[calc(100vw-1rem)] rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-float"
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
          {links.map((link) => (
            <DropdownMenu.Item key={link.href} asChild className={ITEM}>
              <Link href={link.href}>{link.label}</Link>
            </DropdownMenu.Item>
          ))}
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
