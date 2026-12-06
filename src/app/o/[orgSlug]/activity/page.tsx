import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPageCtx, roleAllows } from "@/server/identity";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/activity">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "audit.view")) notFound();
  return { title: "Activity" };
}

/**
 * Placeholder so the Activity link of the sidebar works (ticket 05). Ticket 09 replaces it
 * with the audit log (and FORBIDDEN for other roles, AC14); until then they get a 404.
 */
export default async function ActivityPage({ params }: PageProps<"/o/[orgSlug]/activity">) {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "audit.view")) notFound();
  return (
    <div className="max-w-3xl">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Activity</h1>
      <p className="mt-2 text-muted-foreground">
        Who changed what in your organisation, and when. The activity log is not available yet.
      </p>
    </div>
  );
}
