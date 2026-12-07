"use client";

import { Menu, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Pill } from "./buttons";

const LINKS = [
  { href: "#features", label: "Features" },
  { href: "#how-it-works", label: "How it works" },
  { href: "#plans", label: "Plans" },
  { href: "#faq", label: "FAQ" },
] as const;

const LINK_CLASS =
  "rounded-full px-3 py-2 text-[15px] text-[var(--ld-fg)] hover:bg-[var(--ld-mint)]";

/** Sticky header: anchors and pills from 768 px up, a disclosure menu below. */
export function SiteHeader({ demo }: { demo: boolean }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--ld-line)] bg-[var(--ld-bg)]/90 backdrop-blur">
      <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center justify-between gap-4 px-5 sm:px-8">
        <Link
          href="/"
          className="flex items-center gap-2 font-heading text-lg font-semibold tracking-tight"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6 text-[var(--ld-accent)]">
            <path
              d="M3 11.5 12 4l9 7.5V20H3z M9 20v-5h6v5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </svg>
          Hostel Management
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} className={LINK_CLASS}>
              {link.label}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          {demo ? (
            <Link href="/sign-in" className={LINK_CLASS}>
              Try the demo
            </Link>
          ) : null}
          <Link href="/sign-in" className={LINK_CLASS}>
            Sign in
          </Link>
          <Pill href="/sign-up" variant="mint">
            Get started
          </Pill>
        </div>

        <button
          type="button"
          className="inline-flex size-11 items-center justify-center rounded-full border border-[var(--ld-line)] md:hidden"
          aria-expanded={open}
          aria-controls="landing-menu"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? (
            <X aria-hidden="true" className="size-5" />
          ) : (
            <Menu aria-hidden="true" className="size-5" />
          )}
          <span className="sr-only">{open ? "Close menu" : "Open menu"}</span>
        </button>
      </div>

      <div id="landing-menu" hidden={!open} className="border-t border-[var(--ld-line)] md:hidden">
        <nav aria-label="Mobile" className="mx-auto flex max-w-[1280px] flex-col gap-1 px-5 py-4">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} onClick={close} className={`${LINK_CLASS} py-3`}>
              {link.label}
            </a>
          ))}
          {demo ? (
            <Link href="/sign-in" onClick={close} className={`${LINK_CLASS} py-3`}>
              Try the demo
            </Link>
          ) : null}
          <Link href="/sign-in" onClick={close} className={`${LINK_CLASS} py-3`}>
            Sign in
          </Link>
          <Pill href="/sign-up" variant="accent" className="mt-2">
            Get started
          </Pill>
        </nav>
      </div>
    </header>
  );
}
