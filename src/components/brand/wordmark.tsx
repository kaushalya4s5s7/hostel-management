import Link from "next/link";
import { cn } from "@/lib/utils";

/** The wordmark's 3×3 bed-grid mark: nine rounded cells, three of them tinted. */
export function WordmarkMark({ className }: { className?: string }) {
  const tinted = new Map([
    [1, "fill-primary"],
    [5, "fill-primary/55"],
    [6, "fill-primary/55"],
  ]);
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      className={cn("size-6", className)}
    >
      {Array.from({ length: 9 }, (_, index) => (
        <rect
          key={index}
          x={(index % 3) * 9}
          y={Math.floor(index / 3) * 9}
          width={6}
          height={6}
          rx={1.6}
          className={tinted.get(index) ?? "fill-foreground/20"}
        />
      ))}
    </svg>
  );
}

/** The product name with its mark; links to the public home page unless `href` is null. */
export function Wordmark({ href = "/", className }: { href?: string | null; className?: string }) {
  const content = (
    <>
      <WordmarkMark />
      <span className="font-heading text-lg font-semibold tracking-tight">Hostel Management</span>
    </>
  );
  const classes = cn("inline-flex items-center gap-2.5 rounded-lg", className);
  return href ? (
    <Link href={href} className={classes}>
      {content}
    </Link>
  ) : (
    <span className={classes}>{content}</span>
  );
}
