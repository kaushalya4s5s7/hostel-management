import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPageCtx, roleAllows } from "@/server/identity";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/staff">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "staff.manage")) notFound();
  return { title: "Staff" };
}

/**
 * Placeholder so the Staff link of the sidebar works (ticket 05). Ticket 07 replaces it with
 * members, pending invitations and the invite form. Roles without `staff.manage` get a 404
 * until then (ticket 07 decides the final answer for them).
 */
export default async function StaffPage({ params }: PageProps<"/o/[orgSlug]/staff">) {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "staff.manage")) notFound();
  return (
    <div className="max-w-3xl">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Staff</h1>
      <p className="mt-2 text-muted-foreground">
        Invite wardens, accountants and maintenance staff, and choose who can sign in. Inviting
        staff is not available yet.
      </p>
    </div>
  );
}
