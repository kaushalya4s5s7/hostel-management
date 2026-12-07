import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const BASE =
  "ld-pill inline-flex min-h-11 items-center justify-center rounded-full px-6 text-[15px] font-medium whitespace-nowrap";

const VARIANTS = {
  accent: "bg-[var(--ld-accent)] text-[var(--ld-accent-fg)] hover:bg-[var(--ld-accent-hover)]",
  mint: "bg-[var(--ld-mint)] text-[var(--ld-mint-fg)] hover:bg-[var(--ld-mint-hover)]",
  outline: "border border-[var(--ld-line)] text-[var(--ld-fg)] hover:bg-[var(--ld-mint)]",
  light: "bg-white text-[#0e2a24] hover:bg-[#d9f0ea]",
} as const;

/** A pill-shaped link (Next `Link`), the landing page's only button shape. */
export function Pill({
  href,
  variant = "accent",
  className,
  children,
}: {
  href: string;
  variant?: keyof typeof VARIANTS;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={cn(BASE, VARIANTS[variant], className)}>
      {children}
    </Link>
  );
}

/** Small all-caps section label. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="text-[13px] font-medium tracking-[0.08em] text-[var(--ld-muted)] uppercase">
      {children}
    </p>
  );
}
