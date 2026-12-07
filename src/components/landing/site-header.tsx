"use client";

import { Menu, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Wordmark } from "@/components/brand/wordmark";
import { Pill } from "./buttons";

const LINKS = [
  { href: "#features", label: "Features" },
  { href: "#how-it-works", label: "How it works" },
  { href: "#plans", label: "Plans" },
  { href: "#faq", label: "FAQ" },
] as const;

const LINK_CLASS =
  "rounded-full px-3 py-2 text-[15px] text-[var(--ld-fg)] hover:bg-[var(--ld-mint)]";

const MENU_LINK_CLASS =
  "rounded-2xl px-4 py-3 text-[15px] text-[var(--ld-fg)] hover:bg-[var(--ld-mint)]";

const FLOAT_SHADOW = "shadow-[0_10px_34px_-12px_rgb(0_0_0/0.28)]";

/**
 * Floating header: a frosted pill that sits clear of the page's top edge and stays there while
 * the page scrolls. Anchors and pills from 768 px up; below that a disclosure menu that opens as
 * its own card under the pill, over the page.
 */
export function SiteHeader({ demo }: { demo: boolean }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <header className="sticky top-3 z-30 px-3 sm:top-4 sm:px-6">
      <div
        className={`ld-glass-header mx-auto flex h-16 w-full max-w-[1120px] items-center justify-between gap-4 rounded-full border border-[var(--ld-line)] pr-2.5 pl-5 sm:pl-6 ${FLOAT_SHADOW}`}
      >
        <Wordmark />

        <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} className={LINK_CLASS}>
              {link.label}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-1 md:flex">
          {demo ? (
            <Link href="/sign-in" className={LINK_CLASS}>
              Try the demo
            </Link>
          ) : null}
          <Link href="/sign-in" className={LINK_CLASS}>
            Sign in
          </Link>
          <Pill href="/sign-up" variant="accent" className="ml-1">
            Get started
          </Pill>
        </div>

        <button
          type="button"
          className="inline-flex size-11 items-center justify-center rounded-full border border-[var(--ld-line)] hover:bg-[var(--ld-mint)] md:hidden"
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

      <div
        id="landing-menu"
        hidden={!open}
        className={`absolute inset-x-3 top-full mt-2 rounded-[28px] border border-[var(--ld-line)] bg-[var(--ld-bg)] sm:inset-x-6 md:hidden ${FLOAT_SHADOW}`}
      >
        <nav aria-label="Mobile" className="flex flex-col gap-1 p-3">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} onClick={close} className={MENU_LINK_CLASS}>
              {link.label}
            </a>
          ))}
          {demo ? (
            <Link href="/sign-in" onClick={close} className={MENU_LINK_CLASS}>
              Try the demo
            </Link>
          ) : null}
          <Link href="/sign-in" onClick={close} className={MENU_LINK_CLASS}>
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
