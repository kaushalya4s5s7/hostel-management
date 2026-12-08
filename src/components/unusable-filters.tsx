import Link from "next/link";

/**
 * The notice a list page shows when its address carries a filter value that is not in the
 * filter's list (billing AC22, review-round-1 AC7). Renders nothing when every filter is usable.
 */
export function UnusableFilters({
  labels,
  href,
  linkLabel,
}: {
  /** The form labels of the unusable filters. */
  labels: readonly string[];
  /** The page without filters. */
  href: string;
  linkLabel: string;
}) {
  if (labels.length === 0) return null;
  return (
    <div
      role="alert"
      className="mt-3 max-w-3xl rounded-panel border border-destructive/40 bg-destructive/10 p-4 text-sm"
    >
      <p className="font-semibold">These filters can&apos;t be used</p>
      <p className="mt-1">
        {labels.join(", ")}: not a value from the list, so the list below ignores{" "}
        {labels.length === 1 ? "it" : "them"}.
      </p>
      <Link
        href={href}
        className="mt-2 inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
      >
        {linkLabel}
      </Link>
    </div>
  );
}
