import type { Metadata } from "next";
import { Wallet } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { INVOICE_KIND_LABELS } from "@/lib/billing/labels";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { listOwnInvoices } from "@/server/billing";
import { propertyDate } from "@/lib/dates";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Payments" };
}

const linkClass =
  "inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline";

/**
 * Payments (F15.1 dues): the open invoices, oldest due date first, with "Overdue" as text.
 * Dues, paying online and receipts join this page with the payments feature.
 */
export default async function PortalPaymentsPage() {
  const ctx = await getPortalCtx();
  const invoices = await listOwnInvoices(ctx).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "NOT_FOUND") return [];
    throw error;
  });
  const today = propertyDate(new Date());
  const open = invoices
    .filter((invoice) => invoice.status !== "void" && invoice.amountDuePaise > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return (
    <>
      <PageHeader title="Payments" />
      <div className="mt-6 flex flex-col gap-6">
        {open.length === 0 ? (
          <EmptyState icon={<Wallet />} title="You're all paid up">
            Nothing is due right now.
          </EmptyState>
        ) : (
          <section aria-labelledby="open-invoices">
            <h2 id="open-invoices" className="font-heading text-xl font-semibold">
              Open invoices
            </h2>
            <ul className="mt-3 flex flex-col gap-3">
              {open.map((invoice) => (
                <li key={invoice.id}>
                  <Link
                    href={`/portal/invoices/${invoice.id}`}
                    className="flex min-h-11 flex-col gap-1 rounded-panel border bg-card p-4 hover:bg-muted/50"
                  >
                    <span className="font-medium">
                      {invoice.number} · {INVOICE_KIND_LABELS[invoice.kind]}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      Due {formatDay(invoice.dueDate)}
                      {invoice.dueDate < today ? " · Overdue" : ""}
                    </span>
                    <span className="font-semibold tabular-nums">
                      {formatPaise(invoice.amountDuePaise)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        <Link href="/portal/invoices" className={linkClass}>
          All invoices
        </Link>
      </div>
    </>
  );
}
