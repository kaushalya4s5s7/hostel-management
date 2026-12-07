import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { INVOICE_KIND_LABELS, INVOICE_STATUS_LABELS } from "@/lib/billing/labels";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { listOwnInvoices } from "@/server/billing";
import { getPortalCtx } from "@/server/identity";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Invoices" };
}

/** The resident's own invoices, newest first, with what they ask for (FR-15, F7.3). */
export default async function PortalInvoicesPage() {
  const ctx = await getPortalCtx();
  const invoices = await listOwnInvoices(ctx);
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Invoices</h1>
      {invoices.length === 0 ? (
        <div className="mt-6 rounded-lg border border-dashed bg-card p-5">
          <p className="font-medium">No invoices yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {ctx.orgName} sends your rent invoice here when it is issued.
          </p>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-3">
          {invoices.map((invoice) => (
            <li key={invoice.id}>
              <Link
                href={`/portal/invoices/${invoice.id}`}
                className="flex min-h-11 flex-col gap-2 rounded-lg border bg-card p-4 hover:bg-muted"
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{invoice.number}</span>
                  <Badge variant={invoice.status === "void" ? "outline" : "secondary"}>
                    {INVOICE_STATUS_LABELS[invoice.status]}
                  </Badge>
                </span>
                <span className="text-sm text-muted-foreground">
                  {INVOICE_KIND_LABELS[invoice.kind]}
                  {invoice.periodStart ? ` · from ${formatDay(invoice.periodStart)}` : ""}
                </span>
                <span className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span>
                    Total{" "}
                    <strong className="tabular-nums">{formatPaise(invoice.totalPaise)}</strong>
                  </span>
                  <span>
                    {invoice.status === "void" ? (
                      "Void"
                    ) : (
                      <>
                        Due{" "}
                        <strong className="tabular-nums">
                          {formatPaise(invoice.amountDuePaise)}
                        </strong>{" "}
                        by {formatDay(invoice.dueDate)}
                      </>
                    )}
                  </span>
                </span>
              </Link>
              {invoice.status !== "void" && invoice.amountDuePaise > 0 ? (
                <Link
                  href={`/portal/payments?invoice=${invoice.id}`}
                  className={buttonVariants({ variant: "outline", className: "mt-2 min-h-11" })}
                >
                  Pay
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
