import type { Metadata } from "next";
import { forbidden } from "next/navigation";
import { NEW_PROPERTY, PropertyForm } from "@/components/inventory/property-form";
import { getPageCtx, roleAllows } from "@/server/identity";
import { createPropertyAction } from "../actions";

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
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Add property</h1>
      <p className="mt-2 mb-8 text-muted-foreground">
        The policies start with sensible defaults; you can change them later in Settings.
      </p>
      <PropertyForm orgSlug={ctx.orgSlug} initial={NEW_PROPERTY} submit={createPropertyAction} />
    </div>
  );
}
