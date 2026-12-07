import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties, PROPERTY_MODE_LABELS } from "@/server/inventory";
import { orNotFound } from "./page-guard";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/properties">): Promise<Metadata> {
  await getPageCtx((await params).orgSlug);
  return { title: "Properties" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/**
 * Properties in the member's scope (AC1, AC3): name, code, type, status, physical and sellable
 * beds, and the portfolio totals (the sums of the rows). Archived ones only under "Show
 * archived". A member scoped to no property sees the empty state, not an error.
 */
export default async function PropertiesPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/properties">) {
  const ctx = await getPageCtx((await params).orgSlug);
  const showArchived = (await searchParams).archived === "1";
  const list = await orNotFound(listProperties(ctx, { includeArchived: showArchived }));
  const canManage = roleAllows(ctx.role, "property.manage");
  const base = `/o/${ctx.orgSlug}/properties`;

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-3xl font-semibold tracking-tight">Properties</h1>
          <p className="mt-2 text-muted-foreground">
            The buildings of {ctx.orgName} and the beds in them.
          </p>
        </div>
        {canManage ? (
          <Link href={`${base}/new`} className={buttonVariants()}>
            Add property
          </Link>
        ) : null}
      </div>

      <dl className="mt-8 grid grid-cols-2 gap-3 sm:max-w-md">
        <div className="rounded-lg border bg-card p-4">
          <dt className="text-sm text-muted-foreground">Physical beds</dt>
          <dd className="font-heading text-2xl font-semibold">{list.totals.physicalBeds}</dd>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <dt className="text-sm text-muted-foreground">Sellable beds</dt>
          <dd className="font-heading text-2xl font-semibold">{list.totals.sellableBeds}</dd>
        </div>
      </dl>

      {list.properties.length === 0 ? (
        <section className="mt-10 rounded-lg border border-dashed p-8 text-center">
          <h2 className="font-heading text-xl font-semibold">
            {canManage ? "Add your first property" : "No properties yet"}
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {canManage
              ? "A property holds your rooms and beds, and its own rules for notice, billing and holds."
              : "You aren't assigned to a property yet. Ask your organisation's owner."}
          </p>
          {canManage ? (
            <Link href={`${base}/new`} className={`${buttonVariants()} mt-5`}>
              Add property
            </Link>
          ) : null}
        </section>
      ) : (
        <div className="mt-8 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Name
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Code
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Type
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Status
                </th>
                <th scope="col" className="py-2 pr-4 text-right font-medium">
                  Physical beds
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Sellable beds
                </th>
              </tr>
            </thead>
            <tbody>
              {list.properties.map((property) => (
                <tr key={property.id} className="border-b">
                  <td className="py-3 pr-4">
                    <Link href={`${base}/${property.id}/structure`} className={LINK_CLASS}>
                      {property.name}
                    </Link>
                  </td>
                  <td className="py-3 pr-4">{property.code}</td>
                  <td className="py-3 pr-4">{PROPERTY_MODE_LABELS[property.mode]}</td>
                  <td className="py-3 pr-4">
                    <Badge variant={property.status === "active" ? "secondary" : "outline"}>
                      {property.status === "active" ? "Active" : "Archived"}
                    </Badge>
                  </td>
                  <td className="py-3 pr-4 text-right tabular-nums">{property.physicalBeds}</td>
                  <td className="py-3 text-right tabular-nums">{property.sellableBeds}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-6">
        {showArchived ? (
          <Link href={base} className={LINK_CLASS}>
            Hide archived
          </Link>
        ) : (
          <Link href={`${base}?archived=1`} className={LINK_CLASS}>
            Show archived
          </Link>
        )}
      </p>
    </div>
  );
}
