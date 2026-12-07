"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NavItemIcon } from "./nav-icon";
import { isCurrent, PORTAL_NAV } from "./nav-items";
import { UnreadCount } from "./unread-count";

/**
 * The resident portal's bottom navigation (spec "Shells"): fixed to the bottom of the screen,
 * thumb-reachable, each tab an icon above its label, at least 44 px tall.
 */
export function PortalNav({ unread = 0 }: { unread?: number }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Portal"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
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
              className="group/tab relative flex min-h-14 flex-col items-center justify-center gap-0.5 py-1.5 text-center text-xs text-muted-foreground hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
            >
              <span className="flex h-7 w-14 items-center justify-center rounded-full transition-colors duration-150 group-aria-[current=page]/tab:bg-accent group-aria-[current=page]/tab:text-accent-foreground">
                <NavItemIcon icon={item.icon} className="size-5" />
              </span>
              {item.icon === "inbox" && unread > 0 ? (
                <span className="absolute top-1 left-1/2 ml-2.5">
                  <UnreadCount count={unread} />
                </span>
              ) : null}
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
