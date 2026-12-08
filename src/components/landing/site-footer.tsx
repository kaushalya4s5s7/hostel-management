import Link from "next/link";
import { Wordmark } from "@/components/brand/wordmark";
import { Pill } from "./buttons";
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
    title: "For operators",
    links: [
      { href: "#day", label: "A day with Jostel" },
      { href: "#promise", label: "Our promise" },
      { href: "#faq", label: "FAQ" },
    ],
  },
  {
    title: "Account",
    links: [
      { href: "/sign-up", label: "Get started" },
      { href: "/sign-in", label: "Sign in" },
      { href: "/privacy", label: "Privacy policy" },
      { href: "/terms", label: "Terms of use" },
    ],
  },
];

const FOOTER_LINK =
  "inline-block py-1.5 text-base hover:underline underline-offset-4 text-[var(--ld-footer-fg)]";

export function SiteFooter() {
  return (
    <footer className="mx-auto w-full max-w-[1280px] px-3 sm:px-5">
      <div className="relative overflow-hidden rounded-t-[28px] bg-[var(--ld-footer)] text-[var(--ld-footer-fg)]">
        <div className="relative z-10 px-6 pt-14 sm:px-12">
          <div className="grid gap-10 md:grid-cols-[1.2fr_2fr]">
            <div>
              <Wordmark className="text-[var(--ld-footer-fg)]" />
              <p className="mt-4 max-w-[26rem] text-[var(--ld-footer-muted)]">
                Jostel is a record of beds, residents, billing and maintenance for hostels and PGs.
              </p>
            </div>
            <nav
              aria-label="Footer"
              className="grid grid-cols-2 gap-x-6 gap-y-10 border-t border-[var(--ld-brass)] pt-8 sm:grid-cols-3"
            >
              {COLUMNS.map((column) => (
                <div key={column.title}>
                  <p className="font-semibold">{column.title}</p>
                  <ul className="mt-3">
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
          </div>
          <div className="mt-12 flex flex-wrap items-center justify-between gap-4 rounded-[20px] border border-[var(--ld-footer-fg)]/20 px-5 py-4">
            <p className="text-[var(--ld-footer-fg)]">Ready when your first property is.</p>
            <Pill href="/sign-up" variant="light">
              Get started
            </Pill>
          </div>
          <div className="mt-10 flex flex-wrap items-center justify-between gap-6">
            <p className="text-sm text-[var(--ld-footer-muted)]">
              &copy; {new Date().getFullYear()} Jostel. Amounts in rupees, dates in your
              property&apos;s time zone.
            </p>
            <ThemeSwitch className="border-[var(--ld-footer-fg)]/30 bg-transparent [&_label]:text-[var(--ld-footer-fg)] [&_label:has(:checked)]:bg-white/15 [&_label:has(:checked)]:text-[var(--ld-footer-fg)]" />
          </div>
        </div>
        <p
          aria-hidden="true"
          className="pointer-events-none relative mt-6 h-[0.62em] overflow-hidden text-center font-heading text-[clamp(7rem,27vw,22rem)] leading-[0.9] tracking-[-0.03em] text-[var(--ld-footer-fg)]/[0.07] select-none before:content-['Jostel']"
        />
      </div>
    </footer>
  );
}
