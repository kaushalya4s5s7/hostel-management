"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NavItemIcon } from "./nav-icon";
import { isCurrent, PORTAL_NAV } from "./nav-items";

/**
 * The resident portal's bottom navigation (spec "Shells"): fixed to the bottom of the screen,
 * thumb-reachable, each tab an icon above its label, at least 44 px tall.
 */
export function PortalNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Portal"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card pb-[env(safe-area-inset-bottom)]"
    >
      <ul
        className="mx-auto grid max-w-xl"
        style={{ gridTemplateColumns: `repeat(${PORTAL_NAV.length}, minmax(0, 1fr))` }}
      >
        {PORTAL_NAV.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={isCurrent(item, pathname) ? "page" : undefined}
              className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-accent-foreground aria-[current=page]:before:absolute aria-[current=page]:before:inset-x-8 aria-[current=page]:before:top-0 aria-[current=page]:before:h-0.5 aria-[current=page]:before:rounded-full aria-[current=page]:before:bg-primary"
            >
              <NavItemIcon icon={item.icon} className="size-5" />
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
