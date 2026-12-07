import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  ADJUSTMENT_REASON_LABELS,
  INVOICE_KIND_LABELS,
  INVOICE_STATUS_LABELS,
} from "@/lib/billing/labels";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { getOwnInvoice, type InvoiceDetail } from "@/server/billing";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";

async function load(invoiceId: string) {
  const ctx = await getPortalCtx();
  try {
    return { ctx, invoice: await getOwnInvoice(ctx, { invoiceId }) };
  } catch (error) {
    // Another resident's invoice and an unknown one are the same page.
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
}

export async function generateMetadata({
  params,
}: PageProps<"/portal/invoices/[invoiceId]">): Promise<Metadata> {
  const { invoice } = await load((await params).invoiceId);
  return { title: invoice.number };
}

function lineAmount(line: InvoiceDetail["lines"][number]): string {
  return formatPaise(line.amountPaise);
}

/** One of the resident's invoices: its lines, adjustments, what is due, and the PDF. */
export default async function PortalInvoicePage({
  params,
}: PageProps<"/portal/invoices/[invoiceId]">) {
  const { ctx, invoice } = await load((await params).invoiceId);
  const voided = invoice.status === "void";
  return (
    <>
      <Link
        href="/portal/invoices"
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Invoices
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">{invoice.number}</h1>
        <Badge variant={voided ? "outline" : "secondary"}>
          {INVOICE_STATUS_LABELS[invoice.status]}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {INVOICE_KIND_LABELS[invoice.kind]} · issued {formatDay(invoice.issueDate)} · due{" "}
        {formatDay(invoice.dueDate)}
      </p>
      {voided ? (
        <p role="status" className="mt-3 rounded-lg bg-muted px-4 py-3 text-sm font-medium">
          This invoice was voided. You don&apos;t owe anything for it.
        </p>
      ) : null}
      {invoice.adjustsNumber ? (
        <p className="mt-3 text-sm">
          Adjusts{" "}
          <Link
            href={`/portal/invoices/${invoice.adjustsInvoiceId}`}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {invoice.adjustsNumber}
          </Link>
        </p>
      ) : null}

      <ul className="mt-6 flex flex-col gap-2">
        {invoice.lines.map((line) => (
          <li
            key={line.id}
            className="flex items-start justify-between gap-4 rounded-lg border bg-card p-3 text-sm"
          >
            <span className="min-w-0 break-words">{line.description}</span>
            <span className="whitespace-nowrap tabular-nums">{lineAmount(line)}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-4 flex flex-col gap-1 text-sm">
        <div className="flex justify-between gap-4">
          <dt>Total</dt>
          <dd className="font-semibold tabular-nums">{formatPaise(invoice.totalPaise)}</dd>
        </div>
        {invoice.adjustments.some((a) => a.status !== "void") ? (
          <div className="flex justify-between gap-4">
            <dt>Total with adjustments</dt>
            <dd className="font-semibold tabular-nums">
              {formatPaise(invoice.adjustedTotalPaise)}
            </dd>
          </div>
        ) : null}
        {!voided && invoice.kind !== "adjustment" ? (
          <div className="flex justify-between gap-4">
            <dt>Amount due</dt>
            <dd className="font-semibold tabular-nums">{formatPaise(invoice.amountDuePaise)}</dd>
          </div>
        ) : null}
      </dl>
      {!voided && invoice.kind !== "adjustment" && invoice.amountDuePaise > 0 ? (
        <p className="mt-4">
          <Link
            href={`/portal/payments?invoice=${invoice.id}`}
            className="inline-flex min-h-11 items-center rounded-xl border px-4 text-sm font-medium hover:bg-muted"
          >
            Pay
          </Link>
        </p>
      ) : null}

      {invoice.adjustments.length > 0 ? (
        <section aria-labelledby="adjustments" className="mt-8">
          <h2 id="adjustments" className="font-heading text-lg font-semibold">
            Adjustments
          </h2>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {invoice.adjustments.map((adjustment) => (
              <li
                key={adjustment.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3"
              >
                <span>
                  <Link
                    href={`/portal/invoices/${adjustment.id}`}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {adjustment.number}
                  </Link>{" "}
                  · {ADJUSTMENT_REASON_LABELS[adjustment.reason]}
                  {adjustment.status === "void" ? " (void)" : ""}
                </span>
                <span className="tabular-nums">{formatPaise(adjustment.totalPaise)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="mt-8">
        <a
          href={`/api/invoices/${invoice.id}/pdf?org=${ctx.orgSlug}`}
          className={buttonVariants({ className: "min-h-11" })}
        >
          Download PDF
        </a>
      </div>
    </>
  );
}
