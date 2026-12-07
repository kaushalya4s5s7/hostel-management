import type { Metadata } from "next";
import Link from "next/link";
import { forbidden, notFound } from "next/navigation";
import { TicketForm } from "@/components/maintenance/ticket-form";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties, listRooms } from "@/server/inventory";
import { createTicketAction } from "../actions";

async function guard(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ticket.view")) notFound();
  if (!roleAllows(ctx.role, "ticket.manage")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/maintenance/new">): Promise<Metadata> {
  await guard((await params).orgSlug);
  return { title: "Raise ticket" };
}

export default async function NewTicketPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/maintenance/new">) {
  const ctx = await guard((await params).orgSlug);
  const query = await searchParams;
  const { properties } = await listProperties(ctx);
  const active = properties.filter((p) => p.status === "active");
  const chosen = typeof query.property === "string" ? query.property : "";
  const propertyId =
    active.find((p) => p.id === chosen)?.id ?? (active.length === 1 ? active[0]!.id : "");
  const rooms = propertyId ? await listRooms(ctx, { propertyId }) : [];
  return (
    <div className="max-w-3xl">
      <Link
        href={`/o/${ctx.orgSlug}/maintenance`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Maintenance
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight">Raise ticket</h1>
      <p className="mt-2 mb-8 text-muted-foreground">
        Describe the problem and where it is. Notes on a ticket are visible to the resident it
        concerns.
      </p>
      {active.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          There is no active property in your scope to raise a ticket for.
        </p>
      ) : (
        <TicketForm
          // A new property means new rooms: start the form afresh.
          key={propertyId}
          orgSlug={ctx.orgSlug}
          properties={active.map((p) => ({ id: p.id, name: p.name }))}
          propertyId={propertyId}
          rooms={rooms.map((room) => ({
            id: room.id,
            number: room.number,
            beds: room.beds.map((bed) => ({ id: bed.id, code: bed.code })),
          }))}
          submit={createTicketAction}
        />
      )}
    </div>
  );
}
