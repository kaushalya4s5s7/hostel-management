import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { NewImportForm } from "@/components/imports/new-import-form";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { getPageCtx, roleAllows } from "@/server/identity";
import { kindsOfRole, listImportProperties } from "@/server/imports";
import { env } from "@/server/env";
import { orNotFound } from "../../properties/page-guard";
import { confirmImportUploadAction, requestImportUploadAction } from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "import.manage")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/imports/new">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "New import" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** New import: the kind (an accountant sees opening balances only), the property and the file. */
export default async function NewImportPage({ params }: PageProps<"/o/[orgSlug]/imports/new">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const properties = await orNotFound(listImportProperties(ctx));
  const kinds = kindsOfRole(ctx.role).filter((kind) => kind !== "occupancy");
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <Link href={`/o/${ctx.orgSlug}/imports`} className={LINK_CLASS}>
          ← Imports
        </Link>
        <PageHeader
          className="mt-2"
          title="New import"
          subtitle="Choose what you are importing and upload your file. Nothing is saved until you have reviewed it."
        />
      </div>
      {properties.length === 0 ? (
        <EmptyState title="No property to import into">
          Add a property first, then come back to import into it.
        </EmptyState>
      ) : (
        <NewImportForm
          orgSlug={ctx.orgSlug}
          kinds={kinds}
          properties={properties}
          maxBytes={env().IMPORT_MAX_BYTES}
          request={requestImportUploadAction}
          confirm={confirmImportUploadAction}
        />
      )}
    </div>
  );
}
