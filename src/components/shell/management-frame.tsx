"use client";

import { KeyRound, Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ThemeSwitch } from "@/components/theme/theme-switch";
import type { OrgRole } from "@/lib/roles";
import { DemoBanner } from "./demo-banner";
import { NavItemIcon } from "./nav-icon";
import { isCurrent, type NavItem } from "./nav-items";
import { RoleSwitcher, type SwitchRole } from "./role-switcher";
import { UserMenu } from "./user-menu";

const PANEL_ID = "management-sections";

interface Props {
  orgName: string;
  /** The demo organisation: every page shows the "Demo data" banner (AC18). */
  isDemo: boolean;
  roleLabel: string;
  items: readonly NavItem[];
  user: { name: string; email: string };
  /** Organisation links for the user menu (Plan and usage, Help). */
  menuLinks?: readonly { label: string; href: string }[];
  /** A status banner (subscription, support access) shown above the page. */
  banner?: ReactNode;
  /** The user's roles in this organisation; with several, the role line is a switcher. */
  roles: {
    orgSlug: string;
    activeMembershipId: string;
    memberships: readonly { membershipId: string; role: OrgRole }[];
    switchRole: SwitchRole;
  };
  children: ReactNode;
}

/**
 * The management shell (spec "Shells", doc 05 §5.12): header with the organisation, the active
 * role and the user menu; a sidebar of the sections the role may use. Below 768 px the sidebar
 * is a disclosure behind "Menu": opening moves focus to the first section, Escape closes it
 * and returns focus to the button, and following a link closes it (the current page's too).
 */
export function ManagementFrame({
  orgName,
  isDemo,
  roleLabel,
  items,
  user,
  menuLinks,
  banner,
  roles,
  children,
}: Props) {
  const pathname = usePathname();
  // Open only for the page it was opened on, so navigating closes it without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const button = useRef<HTMLButtonElement>(null);
  const firstLink = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (open) firstLink.current?.focus();
  }, [open]);

  function close(event: KeyboardEvent) {
    if (event.key !== "Escape" || !open) return;
    event.stopPropagation();
    setOpenOn(null);
    button.current?.focus();
  }

  return (
    <div className="grid flex-1 grid-rows-[auto_auto_1fr] md:grid-cols-[16rem_minmax(0,1fr)] md:grid-rows-[auto_1fr]">
      <header className="row-start-1 flex min-h-16 items-center gap-2 border-b bg-background px-2 sm:px-4 md:col-start-2 md:row-start-1 md:px-8">
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={PANEL_ID}
          onClick={() => setOpenOn(open ? null : pathname)}
          onKeyDown={close}
          className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-muted md:hidden"
        >
          {open ? (
            <X aria-hidden="true" className="size-5" />
          ) : (
            <Menu aria-hidden="true" className="size-5" />
          )}
          <span className="max-[359px]:sr-only">Menu</span>
        </button>
        <div className="min-w-0 flex-1 py-2">
          <p className="truncate font-heading text-lg leading-tight font-semibold tracking-tight">
            {orgName}
          </p>
          {roles.memberships.length > 1 ? (
            <RoleSwitcher {...roles} />
          ) : (
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted-foreground">
              <KeyRound aria-hidden="true" className="size-3.5 shrink-0" />
              <span>
                <span className="sr-only">Role: </span>
                {roleLabel}
              </span>
            </p>
          )}
        </div>
        <UserMenu name={user.name} email={user.email} links={menuLinks} />
      </header>

      <aside
        id={PANEL_ID}
        onKeyDown={close}
        className={`${open ? "flex" : "hidden"} row-start-2 flex-col border-b bg-card md:sticky md:top-0 md:col-start-1 md:row-span-2 md:row-start-1 md:flex md:h-dvh md:border-r md:border-b-0`}
      >
        <Link
          href="/orgs"
          className="hidden min-h-16 items-center border-b px-5 font-heading text-lg font-semibold tracking-tight md:flex"
        >
          Hostel Management
        </Link>
        <nav aria-label="Sections" className="flex-1 px-2 py-3 md:px-3 md:py-5">
          <ul className="flex flex-col gap-1">
            {items.map((item, index) => {
              const current = isCurrent(item, pathname);
              return (
                <li key={item.href}>
                  <Link
                    ref={index === 0 ? firstLink : undefined}
                    href={item.href}
                    aria-current={current ? "page" : undefined}
                    // Navigating closes the menu by itself; the current page's link doesn't
                    // navigate, so close it here as well.
                    onClick={() => setOpenOn(null)}
                    className="relative flex min-h-11 items-center gap-3 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-accent-foreground aria-[current=page]:before:absolute aria-[current=page]:before:inset-y-2 aria-[current=page]:before:left-0 aria-[current=page]:before:w-0.5 aria-[current=page]:before:rounded-full aria-[current=page]:before:bg-primary"
                  >
                    <NavItemIcon icon={item.icon} className="size-4 shrink-0" />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="border-t px-2 py-3 md:px-3">
          <ThemeSwitch className="w-full [&>label]:flex-1 [&>label]:px-1" />
        </div>
      </aside>

      <main
        id="main-content"
        tabIndex={-1}
        className="row-start-3 min-w-0 outline-none md:col-start-2 md:row-start-2"
      >
        {isDemo ? <DemoBanner className="border-b sm:px-6 md:px-8" /> : null}
        {banner}
        <div className="px-4 py-8 sm:px-6 md:px-8 md:py-10">{children}</div>
      </main>
    </div>
  );
}
