import Link from "next/link";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** Previous / Next with "Page 2 of 5 · 93 rows"; plain links, so it works without JavaScript. */
export function Pager({
  page,
  pageSize,
  total,
  noun,
  hrefFor,
}: {
  page: number;
  pageSize: number;
  total: number;
  noun: string;
  hrefFor: (page: number) => string;
}) {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  if (lastPage <= 1) return null;
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center gap-4 text-sm">
      {page > 1 ? (
        <Link href={hrefFor(page - 1)} className={LINK_CLASS}>
          Previous
        </Link>
      ) : null}
      <span className="text-muted-foreground">
        Page {Math.min(page, lastPage)} of {lastPage} · {total} {noun}
      </span>
      {page < lastPage ? (
        <Link href={hrefFor(page + 1)} className={LINK_CLASS}>
          Next
        </Link>
      ) : null}
    </nav>
  );
}

export { LINK_CLASS };
