import type { ReactNode } from "react";

/** The page heading of an auth page: the title (an h1) and an optional one-line subtitle. */
export function AuthHeading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="font-heading text-3xl font-semibold md:text-4xl">{title}</h1>
      {children ? <p className="text-base text-muted-foreground">{children}</p> : null}
    </div>
  );
}

/**
 * Marks an auth page with longer content (the account security pages): the layout gives it a
 * solid card in place of the frosted one (see `src/app/(auth)/layout.tsx`).
 */
export function AuthPlain() {
  return <span hidden data-auth-plain="" />;
}
