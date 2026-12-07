import type { Metadata } from "next";
import { ArchiveProperty } from "@/components/inventory/archive-property";
import { PropertyHeader } from "@/components/inventory/property-header";
import { PropertyForm } from "@/components/inventory/property-form";
import { getPageCtx, roleAllows } from "@/server/identity";
import { getProperty } from "@/server/inventory";
import { archivePropertyAction, updatePropertyAction } from "../../actions";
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
      <PropertyHeader orgSlug={ctx.orgSlug} property={property} current="settings" />
      {property.status === "archived" ? (
        <p className="mt-6 text-muted-foreground">
          This property is archived. It is kept for history and can&apos;t be changed.
        </p>
      ) : null}
      <div className="mt-6">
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
            officePhone: property.officePhone ?? "",
            emergencyPhone: property.emergencyPhone ?? "",
            officeEmail: property.officeEmail ?? "",
            officeHours: property.officeHours ?? "",
          }}
          submit={updatePropertyAction}
        />
      </div>
      {editable ? (
        <section aria-labelledby="archive-heading" className="mt-12 border-t pt-6">
          <h2 id="archive-heading" className="font-heading text-xl font-semibold">
            Archive this property
          </h2>
          <p className="mt-1 mb-4 text-sm text-muted-foreground">
            Archiving keeps everything but makes the property read-only. There is no delete.
          </p>
          <ArchiveProperty
            orgSlug={ctx.orgSlug}
            propertyId={property.id}
            propertyName={property.name}
            submit={archivePropertyAction}
          />
        </section>
      ) : null}
    </div>
  );
}
