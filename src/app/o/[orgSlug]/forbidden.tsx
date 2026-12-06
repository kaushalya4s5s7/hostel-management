import Link from "next/link";

/**
 * What a member sees on a page their role doesn't allow (FORBIDDEN, HTTP 403), inside the
 * management shell so their own sections stay one click away (identity-and-access-09, AC14).
 * Only members reach it: a non-member gets the 404 of an unknown organisation (AC8).
 */
export default function Forbidden() {
  return (
    <div className="max-w-3xl">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Not available</h1>
      <p className="mt-2 text-muted-foreground">
        Your role doesn&apos;t allow this page. If you need it, ask your organisation&apos;s owner.
      </p>
      <Link
        href="/orgs"
        className="mt-6 inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        Go to your home page
      </Link>
    </div>
  );
}
