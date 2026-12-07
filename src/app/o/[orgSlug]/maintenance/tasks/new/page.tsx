import type { Metadata } from "next";
import Link from "next/link";
import { forbidden, notFound } from "next/navigation";
import { TaskForm } from "@/components/maintenance/task-form";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import { getTicket, listAssignees } from "@/server/maintenance";
import { orNotFound } from "../../../properties/page-guard";
import { createTaskAction } from "../../actions";

async function guard(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "task.view")) notFound();
  if (!roleAllows(ctx.role, "task.manage") || ctx.role === "maintenance") forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/maintenance/tasks/new">): Promise<Metadata> {
  await guard((await params).orgSlug);
  return { title: "New task" };
}

/** A task, optionally for a ticket (`?ticket=<id>`: its property is used and can't change). */
export default async function NewTaskPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/maintenance/tasks/new">) {
  const ctx = await guard((await params).orgSlug);
  const query = await searchParams;
  const { properties } = await listProperties(ctx);
  const active = properties.filter((p) => p.status === "active");
  const ticketId = typeof query.ticket === "string" ? query.ticket : "";
  const ticket = ticketId ? await orNotFound(getTicket(ctx, { ticketId })) : null;
  const chosen = ticket?.propertyId ?? (typeof query.property === "string" ? query.property : "");
  const propertyId =
    active.find((p) => p.id === chosen)?.id ?? (active.length === 1 ? active[0]!.id : "");
  const assignees = propertyId
    ? await orNotFound(listAssignees(ctx, { propertyId, for: "task" }))
    : [];
  return (
    <div className="max-w-3xl">
      <Link
        href={`/o/${ctx.orgSlug}/maintenance/tasks`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Tasks
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight">New task</h1>
      <p className="mt-2 mb-8 text-muted-foreground">
        {ticket ? `For the ticket "${ticket.title}". ` : ""}The person you choose sees it in their
        work and marks it done.
      </p>
      {active.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          There is no active property in your scope.
        </p>
      ) : (
        <TaskForm
          key={propertyId}
          orgSlug={ctx.orgSlug}
          properties={(ticket ? active.filter((p) => p.id === ticket.propertyId) : active).map(
            (p) => ({ id: p.id, name: p.name }),
          )}
          propertyId={propertyId}
          assignees={assignees.map((a) => ({
            membershipId: a.membershipId,
            name: a.name,
            role: a.role,
          }))}
          ticketId={ticket?.id ?? ""}
          submit={createTaskAction}
        />
      )}
    </div>
  );
}
