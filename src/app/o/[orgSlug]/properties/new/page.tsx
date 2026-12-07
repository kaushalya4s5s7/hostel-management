import type { Metadata } from "next";
import { forbidden } from "next/navigation";
import { NEW_PROPERTY, PropertyForm } from "@/components/inventory/property-form";
import { getPageCtx, roleAllows } from "@/server/identity";
import { createPropertyAction } from "../actions";
import { PageHeader } from "@/components/layout/page-header";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/properties/new">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "property.manage")) forbidden();
  return { title: "Add property" };
}

export default async function NewPropertyPage({
  params,
}: PageProps<"/o/[orgSlug]/properties/new">) {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "property.manage")) forbidden();
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Add property"
        subtitle="The policies start with sensible defaults; you can change them later in Settings."
        className="mb-8"
      />
      <PropertyForm orgSlug={ctx.orgSlug} initial={NEW_PROPERTY} submit={createPropertyAction} />
    </div>
  );
}
