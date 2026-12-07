import type { Metadata } from "next";
import { Building2 } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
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
    <div className="flex max-w-5xl flex-col gap-8">
      <PageHeader
        title="Properties"
        subtitle={`The buildings of ${ctx.orgName} and the beds in them.`}
        actions={
          canManage ? (
            <Link href={`${base}/new`} className={buttonVariants()}>
              Add property
            </Link>
          ) : null
        }
      />

      <div className="grid grid-cols-2 gap-4 sm:max-w-lg">
        <StatTile label="Physical beds" value={list.totals.physicalBeds} />
        <StatTile label="Sellable beds" value={list.totals.sellableBeds} />
      </div>

      {list.properties.length === 0 ? (
        <EmptyState
          icon={<Building2 />}
          title={canManage ? "Add your first property" : "No properties yet"}
          action={
            canManage ? (
              <Link href={`${base}/new`} className={buttonVariants()}>
                Add property
              </Link>
            ) : null
          }
        >
          {canManage
            ? "A property holds your rooms and beds, and its own rules for notice, billing and holds."
            : "You aren't assigned to a property yet. Ask your organisation's owner."}
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <thead className={tableClasses.head}>
              <tr>
                <th scope="col" className={tableClasses.th}>
                  Name
                </th>
                <th scope="col" className={tableClasses.th}>
                  Code
                </th>
                <th scope="col" className={tableClasses.th}>
                  Type
                </th>
                <th scope="col" className={tableClasses.th}>
                  Status
                </th>
                <th scope="col" className={cn(tableClasses.th, tableClasses.numeric)}>
                  Physical beds
                </th>
                <th scope="col" className={cn(tableClasses.th, tableClasses.numeric)}>
                  Sellable beds
                </th>
              </tr>
            </thead>
            <tbody>
              {list.properties.map((property) => (
                <tr key={property.id} className={tableClasses.row}>
                  <td className={tableClasses.cell}>
                    <Link href={`${base}/${property.id}`} className={LINK_CLASS}>
                      {property.name}
                    </Link>
                  </td>
                  <td className={tableClasses.cell}>{property.code}</td>
                  <td className={tableClasses.cell}>{PROPERTY_MODE_LABELS[property.mode]}</td>
                  <td className={tableClasses.cell}>
                    <Badge variant={property.status === "active" ? "secondary" : "outline"}>
                      {property.status === "active" ? "Active" : "Archived"}
                    </Badge>
                  </td>
                  <td className={cn(tableClasses.cell, tableClasses.numeric)}>
                    {property.physicalBeds}
                  </td>
                  <td className={cn(tableClasses.cell, tableClasses.numeric)}>
                    {property.sellableBeds}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p>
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
