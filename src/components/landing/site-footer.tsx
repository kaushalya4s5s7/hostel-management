import Link from "next/link";
import { ThemeSwitch } from "@/components/theme/theme-switch";

const COLUMNS: readonly { title: string; links: readonly { href: string; label: string }[] }[] = [
  {
    title: "Product",
    links: [
      { href: "#features", label: "Features" },
      { href: "#how-it-works", label: "How it works" },
      { href: "#plans", label: "Plans" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/sign-up", label: "Get started" },
      { href: "/sign-in", label: "Sign in" },
    ],
  },
  {
    title: "Resources",
    links: [
      { href: "#faq", label: "FAQ" },
      { href: "#promise", label: "Our promise" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "#promise", label: "Data and privacy" },
      { href: "#plans", label: "Pricing terms" },
    ],
  },
];

const FOOTER_LINK =
  "inline-block py-1.5 text-base hover:underline underline-offset-4 text-[var(--ld-footer-fg)]";

export function SiteFooter() {
  return (
    <footer className="bg-[var(--ld-footer)] text-[var(--ld-footer-fg)]">
      <div className="mx-auto w-full max-w-[1280px] px-5 py-16 sm:px-8">
        <p className="font-heading text-2xl font-semibold tracking-tight">Hostel Management</p>
        <p className="mt-2 max-w-[28rem] text-[var(--ld-footer-muted)]">
          Beds, residents, billing and maintenance for hostels and PGs.
        </p>
        <nav aria-label="Footer" className="mt-14 grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4">
          {COLUMNS.map((column) => (
            <div key={column.title}>
              <p className="font-semibold">{column.title}</p>
              <ul className="mt-4">
                {column.links.map((link) => (
                  <li key={link.label}>
                    {link.href.startsWith("/") ? (
                      <Link href={link.href} className={FOOTER_LINK}>
                        {link.label}
                      </Link>
                    ) : (
                      <a href={link.href} className={FOOTER_LINK}>
                        {link.label}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="mt-14 flex flex-wrap items-center justify-between gap-6 border-t border-[var(--ld-footer-fg)]/15 pt-8">
          <p className="text-sm text-[var(--ld-footer-muted)]">
            &copy; {new Date().getFullYear()} Hostel Management. Amounts in rupees, dates in your
            property&apos;s time zone.
          </p>
          <ThemeSwitch className="bg-transparent" />
        </div>
      </div>
    </footer>
  );
}
