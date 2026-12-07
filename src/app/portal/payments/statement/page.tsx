import type { Metadata } from "next";
import Link from "next/link";
import { StatementTable } from "@/components/payments/statement-table";
import { getPortalCtx } from "@/server/identity";
import { getOwnStatement } from "@/server/payments";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Statement" };
}

const pageOf = (value: string | string[] | undefined) =>
  typeof value === "string" && /^\d{1,6}$/.test(value) && Number(value) >= 1 ? Number(value) : 1;

/** The resident's own statement (F9.1): every posting to their account, oldest first. */
export default async function PortalStatementPage({
  searchParams,
}: PageProps<"/portal/payments/statement">) {
  const ctx = await getPortalCtx();
  const statement = await getOwnStatement(ctx, { page: pageOf((await searchParams).page) });
  return (
    <>
      <Link
        href="/portal/payments"
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Payments
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight">Statement</h1>
      <div className="mt-6">
        <StatementTable
          statement={statement}
          hrefOf={(link) =>
            link.kind === "invoice" ? `/portal/invoices/${link.id}` : `/portal/payments/${link.id}`
          }
          pageHref={(page) => `/portal/payments/statement?page=${page}`}
        />
      </div>
    </>
  );
}
