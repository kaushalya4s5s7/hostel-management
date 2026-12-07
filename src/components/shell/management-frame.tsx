"use client";

import { KeyRound, Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Wordmark } from "@/components/brand/wordmark";
import { ThemeSwitch } from "@/components/theme/theme-switch";
import type { OrgRole } from "@/lib/roles";
import { DemoBanner } from "./demo-banner";
import { NavItemIcon } from "./nav-icon";
import { isCurrent, type NavItem } from "./nav-items";
import { UnreadCount } from "./unread-count";
import { RoleSwitcher, type SwitchRole } from "./role-switcher";
import { HeaderSignOut } from "./header-sign-out";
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
  /** The user's unread notifications, shown next to Inbox (communications). */
  inboxUnread?: number;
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
 * The management shell (spec "Shells", doc 05 §5.12; app-redesign): a sticky sidebar from 768 px
 * (wordmark, organisation and active role, the sections the role may use, theme switch and user
 * menu) and, below that, a slim top bar with the organisation, the user menu and a "Menu"
 * disclosure for the sections: opening moves focus to the first section, Escape closes it and
 * returns focus to the button, and following a link closes it (the current page's too). The
 * sidebar head and the top bar are one `<header>`, so the page has one banner landmark.
 */
export function ManagementFrame({
  orgName,
  isDemo,
  roleLabel,
  items,
  user,
  menuLinks,
  banner,
  inboxUnread = 0,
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
    <div className="flex flex-1 flex-col md:grid md:grid-cols-[17rem_minmax(0,1fr)]">
      {/* The banner landmark: on a phone the slim top bar, from 768 px the sidebar's head. */}
      <header className="bg-sidebar md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:border-r">
        <div className="flex min-h-14 items-center gap-1 border-b px-2 sm:px-4 md:flex-col md:items-stretch md:gap-5 md:border-b-0 md:px-5 md:pt-6 md:pb-2">
          <button
            ref={button}
            type="button"
            aria-expanded={open}
            aria-controls={PANEL_ID}
            onClick={() => setOpenOn(open ? null : pathname)}
            onKeyDown={close}
            className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-3 text-sm font-medium hover:bg-muted md:hidden"
          >
            {open ? (
              <X aria-hidden="true" className="size-5" />
            ) : (
              <Menu aria-hidden="true" className="size-5" />
            )}
            <span className="max-[359px]:sr-only">Menu</span>
          </button>
          <div className="hidden items-center justify-between gap-2 md:flex">
            <Wordmark href="/orgs" />
            <HeaderSignOut always />
          </div>
          <div className="min-w-0 flex-1 px-1 py-1.5 md:flex-none md:rounded-2xl md:border md:bg-card md:px-3.5 md:py-3">
            <p className="truncate font-heading text-base leading-tight font-semibold tracking-tight">
              {orgName}
            </p>
            {roles.memberships.length > 1 ? (
              <RoleSwitcher {...roles} />
            ) : (
              <p className="mt-0.5 flex items-center gap-1.5 text-[13px] text-muted-foreground">
                <KeyRound aria-hidden="true" className="size-3.5 shrink-0" />
                <span>
                  <span className="sr-only">Role: </span>
                  {roleLabel}
                </span>
              </p>
            )}
          </div>
          <div className="flex items-center md:hidden">
            <UserMenu name={user.name} email={user.email} links={menuLinks} />
            <HeaderSignOut />
          </div>
        </div>

        <div
          id={PANEL_ID}
          onKeyDown={close}
          className={`${open ? "flex" : "hidden"} flex-col border-b md:flex md:min-h-0 md:flex-1 md:border-b-0`}
        >
          <nav aria-label="Sections" className="px-2 py-3 md:flex-1 md:overflow-y-auto md:px-3">
            <ul className="flex flex-col gap-0.5">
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
                      className="flex h-10 items-center gap-3 rounded-full px-3.5 text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-accent-foreground"
                    >
                      <NavItemIcon icon={item.icon} className="size-[18px] shrink-0" />
                      {item.label}
                      {item.icon === "inbox" ? <UnreadCount count={inboxUnread} /> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="flex flex-col gap-2 border-t px-2 py-3 md:px-3">
            <ThemeSwitch className="w-full [&>label]:flex-1 [&>label]:px-1" />
            <div className="hidden md:block">
              <UserMenu name={user.name} email={user.email} links={menuLinks} variant="sidebar" />
            </div>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="min-w-0 outline-none">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 md:px-10 md:py-10">
          <div className="mb-6 flex flex-col gap-3 empty:hidden">
            {isDemo ? <DemoBanner /> : null}
            {banner}
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
