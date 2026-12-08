import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand/wordmark";

/** The date the two policy pages were last changed; shown on both. */
export const POLICY_UPDATED = "8 December 2026";

const LINK = "font-medium text-primary underline-offset-4 hover:underline";

/**
 * The frame of the public policy pages (`/privacy`, `/terms`; review-round-1 AC8): the wordmark,
 * one `h1`, the date of the last change, the sections, and links to the other page and home.
 */
export function LegalPage({
  title,
  intro,
  other,
  children,
}: {
  title: string;
  intro: string;
  other: { href: "/privacy" | "/terms"; label: string };
  children: ReactNode;
}) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-10 outline-none sm:px-6 sm:py-14"
    >
      <Link href="/" aria-label="Jostel home" className="self-start">
        <Wordmark />
      </Link>
      <h1 className="mt-10 font-heading text-4xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Last updated {POLICY_UPDATED}</p>
      <p className="mt-6 text-lg">{intro}</p>
      <div className="mt-4 flex flex-col">{children}</div>
      <nav
        aria-label="Policies"
        className="mt-12 flex flex-wrap gap-x-6 gap-y-2 border-t pt-6 text-sm"
      >
        <Link href={other.href} className={`${LINK} inline-flex min-h-11 items-center`}>
          {other.label}
        </Link>
        <Link href="/" className={`${LINK} inline-flex min-h-11 items-center`}>
          Back to the home page
        </Link>
      </nav>
    </main>
  );
}

/** One titled section of a policy page. */
export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="font-heading text-xl font-semibold">{title}</h2>
      <div className="mt-3 flex flex-col gap-3 leading-relaxed text-pretty [&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-2 [&_ul]:pl-5">
        {children}
      </div>
    </section>
  );
}
