import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { StatementTable } from "@/components/payments/statement-table";
import { getPageCtx, roleAllows } from "@/server/identity";
import { residentStatement } from "@/server/payments";
import { orNotFound } from "../../../properties/page-guard";

async function load(orgSlug: string, residentId: string, page: number) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  const statement = await orNotFound(
    residentStatement(ctx, { residentId, page: page >= 1 ? page : undefined }),
  );
  return { ctx, statement };
}

const pageOf = (value: string | string[] | undefined) =>
  typeof value === "string" && /^\d{1,6}$/.test(value) ? Number(value) : 1;

export async function generateMetadata({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/residents/[residentId]/statement">): Promise<Metadata> {
  const { orgSlug, residentId } = await params;
  const { statement } = await load(orgSlug, residentId, pageOf((await searchParams).page));
  return { title: `Statement of ${statement.residentName}` };
}

/**
 * A resident's statement for staff (F9.1, `ledger.view` in the resident's property scope): every
 * ledger transaction, oldest first, 20 a page, with the running dues. Voids and reversals are
 * rows of their own.
 */
export default async function StatementPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/residents/[residentId]/statement">) {
  const { orgSlug, residentId } = await params;
  const { ctx, statement } = await load(orgSlug, residentId, pageOf((await searchParams).page));
  const base = `/o/${ctx.orgSlug}`;
  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <div>
        <Link
          href={`${base}/residents/${residentId}`}
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          ← {statement.residentName}
        </Link>
        <PageHeader
          className="mt-2"
          title="Statement"
          subtitle={`Everything posted to ${statement.residentName}'s account.`}
        />
      </div>
      <StatementTable
        statement={statement}
        hrefOf={(link) =>
          link.kind === "invoice"
            ? `${base}/billing/invoices/${link.id}`
            : `${base}/payments/${link.id}`
        }
        pageHref={(page) => `${base}/residents/${residentId}/statement?page=${page}`}
      />
    </div>
  );
}
