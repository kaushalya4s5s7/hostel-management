import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { NEW_RESIDENT, ResidentForm } from "@/components/residents/resident-form";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import { createResidentAction } from "../actions";

async function guard(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "resident.view")) notFound();
  if (!roleAllows(ctx.role, "resident.manage")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/residents/new">): Promise<Metadata> {
  await guard((await params).orgSlug);
  return { title: "Add resident" };
}

export default async function NewResidentPage({ params }: PageProps<"/o/[orgSlug]/residents/new">) {
  const ctx = await guard((await params).orgSlug);
  const { properties } = await listProperties(ctx);
  return (
    <div className="max-w-3xl">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Add resident</h1>
      <p className="mt-2 mb-8 text-muted-foreground">
        Name and phone are enough to start. The resident can finish the rest from an invitation.
      </p>
      <ResidentForm
        orgSlug={ctx.orgSlug}
        initial={NEW_RESIDENT}
        properties={properties
          .filter((p) => p.status === "active")
          .map((p) => ({ id: p.id, name: p.name }))}
        submit={createResidentAction}
      />
    </div>
  );
}
