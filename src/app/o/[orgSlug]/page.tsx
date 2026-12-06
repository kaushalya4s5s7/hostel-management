import type { Metadata } from "next";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { getPageCtx } from "@/server/identity";

/**
 * Behind the same check as the page (retro R15): for a non-member the title must not name the
 * organisation, so the 404 is the same as for a slug that doesn't exist (AC8).
 */
export async function generateMetadata({ params }: PageProps<"/o/[orgSlug]">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  return { title: ctx.orgName };
}

/**
 * An organisation's start page. Minimal until the management shell (ticket 05): it proves the
 * context (organisation, role) a member gets, and that everyone else gets a 404.
 */
export default async function OrganizationPage({ params }: PageProps<"/o/[orgSlug]">) {
  const ctx = await getPageCtx((await params).orgSlug);
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 outline-none sm:px-6"
    >
      <h1 className="font-heading text-3xl font-semibold tracking-tight">{ctx.orgName}</h1>
      <p className="mt-2 text-muted-foreground">
        You are signed in as {ORG_ROLE_LABELS[ctx.role]}.
      </p>
    </main>
  );
}
