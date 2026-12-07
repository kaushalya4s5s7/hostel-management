import type { Metadata } from "next";
import Link from "next/link";
import { PropertyForm } from "@/components/inventory/property-form";
import { getPageCtx, roleAllows } from "@/server/identity";
import { getProperty } from "@/server/inventory";
import { updatePropertyAction } from "../../actions";
import { orNotFound } from "../../page-guard";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]/settings">): Promise<Metadata> {
  const { orgSlug, propertyId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  return { title: `Settings · ${property.name}` };
}

/** A property's fields and policies (AC1): editable with `property.manage`, else read-only. */
export default async function PropertySettingsPage({
  params,
}: PageProps<"/o/[orgSlug]/properties/[propertyId]/settings">) {
  const { orgSlug, propertyId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const property = await orNotFound(getProperty(ctx, { propertyId }));
  const editable = roleAllows(ctx.role, "property.manage") && property.status === "active";
  return (
    <div className="max-w-3xl">
      <Link
        href={`/o/${ctx.orgSlug}/properties`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        All properties
      </Link>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">
        {property.name} settings
      </h1>
      {property.status === "archived" ? (
        <p className="mt-2 text-muted-foreground">
          This property is archived. It is kept for history and can&apos;t be changed.
        </p>
      ) : null}
      <div className="mt-8">
        <PropertyForm
          orgSlug={ctx.orgSlug}
          propertyId={property.id}
          readOnly={!editable}
          initial={{
            name: property.name,
            code: property.code,
            address: property.address,
            timezone: property.timezone,
            mode: property.mode,
            noticeDays: String(property.noticeDays),
            billingDay: String(property.billingDay),
            graceDays: String(property.graceDays),
            lateFeeRupees: String(property.lateFeeRupees),
            holdHours: String(property.holdHours),
            checkoutRetentionDays: String(property.checkoutRetentionDays),
          }}
          submit={updatePropertyAction}
        />
      </div>
    </div>
  );
}
