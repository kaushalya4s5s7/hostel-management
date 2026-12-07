import type { Metadata } from "next";
import Link from "next/link";
import { ComplaintForm } from "@/components/maintenance/complaint-form";
import { notFound } from "next/navigation";
import { getPortalCtx } from "@/server/identity";
import { createComplaintAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "New complaint" };
}

export default async function NewComplaintPage() {
  const ctx = await getPortalCtx();
  // A former resident can't raise complaints (F15.2): the page isn't offered either.
  if (ctx.portalAccess === "former") notFound();
  return (
    <>
      <Link
        href="/portal/complaints"
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Complaints
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight">New complaint</h1>
      <p className="mt-2 mb-6 text-muted-foreground">
        Tell {ctx.orgName} what needs fixing. You can add photos on the next page. Everything
        written on a complaint is visible to you and to the staff who handle it.
      </p>
      <ComplaintForm submit={createComplaintAction} />
    </>
  );
}
