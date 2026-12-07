"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { label: "Organisations", href: "/platform", exact: true },
  { label: "Support cases", href: "/platform/support", exact: false },
] as const;

/** The platform console's sections as pills; the current one is mint and carries aria-current. */
export function PlatformNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Platform sections">
      <ul className="flex gap-1">
        {LINKS.map((link) => {
          const current = link.exact
            ? pathname === link.href
            : pathname === link.href || pathname.startsWith(`${link.href}/`);
          return (
            <li key={link.href}>
              <Link
                href={link.href}
                aria-current={current ? "page" : undefined}
                className="inline-flex h-10 items-center rounded-full px-3.5 text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-accent-foreground"
              >
                {link.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
