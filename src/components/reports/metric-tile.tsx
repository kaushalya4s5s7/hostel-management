import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/**
 * One metric of the command centre: a link to its drill-down. The whole meaning is text
 * (`summary`, read by screen readers), never colour; the visible figure and hint are decoration
 * of the same sentence.
 */
export function MetricTile({
  href,
  label,
  value,
  hint,
  summary,
}: {
  href: string;
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  /** The full sentence ("12 of 40 beds occupied, 30.0 %"). */
  summary: string;
}) {
  return (
    <Link
      href={href}
      className="group flex min-h-11 flex-col rounded-panel border bg-card p-5 transition-colors duration-150 hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:outline-none"
    >
      <span className="sr-only">{`${label}: ${summary}`}</span>
      <span
        aria-hidden="true"
        className="flex items-center justify-between text-[13px] text-muted-foreground"
      >
        {label}
        <ChevronRight className="size-4 opacity-60 transition-transform group-hover:translate-x-0.5" />
      </span>
      <span
        aria-hidden="true"
        className="mt-2 font-heading text-4xl leading-none font-semibold tracking-[-0.03em] text-primary tabular-nums"
      >
        {value}
      </span>
      {hint ? (
        <span aria-hidden="true" className="mt-2 text-[13px] text-muted-foreground">
          {hint}
        </span>
      ) : null}
    </Link>
  );
}
