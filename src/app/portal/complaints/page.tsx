import type { Metadata } from "next";
import Link from "next/link";
import { PriorityBadge, StatusBadge } from "@/components/maintenance/badges";
import { buttonVariants } from "@/components/ui/button";
import { formatInstant } from "@/lib/dates";
import { TICKET_CATEGORY_LABELS } from "@/lib/maintenance";
import { getPortalCtx } from "@/server/identity";
import { listTickets } from "@/server/maintenance";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Complaints" };
}

/** The resident's own complaints, newest first, with their status in words (F15.1). */
export default async function ComplaintsPage() {
  const ctx = await getPortalCtx();
  const { tickets } = await listTickets(ctx, { status: "all" });
  const former = ctx.portalAccess === "former";
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">Complaints</h1>
        {former ? null : (
          <Link href="/portal/complaints/new" className={buttonVariants({ className: "min-h-11" })}>
            New complaint
          </Link>
        )}
      </div>
      {tickets.length === 0 ? (
        <div className="mt-6 rounded-lg border border-dashed bg-card p-5">
          <p className="font-medium">No complaints yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Something broken or not working? Tell {ctx.orgName} and follow what happens next.
          </p>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-3">
          {tickets.map((ticket) => (
            <li key={ticket.id}>
              <Link
                href={`/portal/complaints/${ticket.id}`}
                className="flex min-h-11 flex-col gap-2 rounded-lg border bg-card p-4 hover:bg-muted"
              >
                <span className="font-medium break-words">{ticket.title}</span>
                <span className="text-sm text-muted-foreground">
                  {TICKET_CATEGORY_LABELS[ticket.category]} · {formatInstant(ticket.createdAt)}
                </span>
                <span className="flex flex-wrap gap-2">
                  <StatusBadge status={ticket.status} />
                  <PriorityBadge priority={ticket.priority} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
