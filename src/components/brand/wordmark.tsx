import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * The mark: a doorway in the primary colour with a J cut into it (stroked in the foreground
 * colour) whose terminal is a brass ball, like a key on a hook. Fixed-colour copy: `app/icon.svg`.
 */
export function WordmarkMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      className={cn("size-6", className)}
    >
      <path d="M4 22V10a8 8 0 0 1 16 0v12z" className="fill-primary" />
      <path
        d="M14.5 7.5v7.2a3 3 0 0 1-6 0"
        fill="none"
        strokeWidth="2.2"
        strokeLinecap="round"
        className="stroke-primary-foreground"
      />
      <circle cx="8.5" cy="14.6" r="1.55" className="fill-brass" />
    </svg>
  );
}

/** The product name with its mark; links to the public home page unless `href` is null. */
export function Wordmark({ href = "/", className }: { href?: string | null; className?: string }) {
  const content = (
    <>
      <WordmarkMark className="size-7" />
      <span className="font-heading text-[1.35rem] leading-none font-semibold tracking-[-0.03em]">
        Jostel
      </span>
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
