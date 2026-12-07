import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { InvoiceActions } from "@/components/billing/invoice-actions";
import { ReminderPanel } from "@/components/communications/reminder-panel";
import { RetryReminders } from "@/components/communications/retry-reminders";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  ADJUSTMENT_REASON_LABELS,
  INVOICE_KIND_LABELS,
  INVOICE_STATUS_LABELS,
  LINE_KIND_LABELS,
} from "@/lib/billing/labels";
import { formatInstant } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { env } from "@/server/env";
import { getInvoice } from "@/server/billing";
import { InvoiceAllocations } from "@/components/payments/invoice-allocations";
import { invoiceAllocations } from "@/server/payments";
import { reminderLog } from "@/server/communications";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../../properties/page-guard";
import { createAdjustmentAction, voidInvoiceAction } from "../../actions";
import { retryReminderEmailsAction } from "../../reminders/actions";

async function load(orgSlug: string, invoiceId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  const invoice = await orNotFound(getInvoice(ctx, { invoiceId }));
  const allocations = await orNotFound(invoiceAllocations(ctx, { invoiceId }));
  return { ctx, invoice, allocations };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/billing/invoices/[invoiceId]">): Promise<Metadata> {
  const { orgSlug, invoiceId } = await params;
  const { invoice } = await load(orgSlug, invoiceId);
  return { title: invoice.number };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** An invoice: header, lines, total, adjustments and the amount due. It never changes. */
export default async function InvoicePage({
  params,
}: PageProps<"/o/[orgSlug]/billing/invoices/[invoiceId]">) {
  const { orgSlug, invoiceId } = await params;
  const { ctx, invoice, allocations } = await load(orgSlug, invoiceId);
  const base = `/o/${ctx.orgSlug}/billing`;
  // The reminders panel: finance staff only (a role with `ledger.view` at `all`); an adjustment
  // is never reminded on its own.
  const reminders =
    invoice.kind === "adjustment" ? null : await orNotFound(reminderLog(ctx, { invoiceId }));
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Billing
        </Link>
        <PageHeader
          className="mt-2"
          title={
            <span className="flex flex-wrap items-center gap-3">
              {invoice.number}
              <Badge variant={invoice.status === "void" ? "outline" : "secondary"}>
                {INVOICE_STATUS_LABELS[invoice.status]}
              </Badge>
            </span>
          }
          subtitle={`${INVOICE_KIND_LABELS[invoice.kind]} for ${invoice.residentName}, ${invoice.propertyName}`}
          actions={
            <>
              <a
                href={`/api/invoices/${invoice.id}/pdf?org=${ctx.orgSlug}`}
                className={buttonVariants({ variant: "outline" })}
              >
                Download PDF
              </a>
              <InvoiceActions
                orgSlug={ctx.orgSlug}
                invoiceId={invoice.id}
                number={invoice.number}
                can={invoice.can}
                thresholdPaise={env().APPROVAL_THRESHOLD_PAISE}
                adjust={createAdjustmentAction}
                voidInvoice={voidInvoiceAction}
              />
            </>
          }
        />
        {invoice.pendingCorrections.length > 0 ? (
          <p role="status" className="mt-4 rounded-xl bg-muted px-4 py-3 text-sm">
            {invoice.pendingCorrections.length === 1
              ? "A correction of this invoice is waiting for approval."
              : `${invoice.pendingCorrections.length} corrections of this invoice are waiting for approval.`}
          </p>
        ) : null}
      </div>

      <dl className="grid gap-x-8 gap-y-3 rounded-panel border bg-card p-5 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">Issued</dt>
          <dd className="font-medium">{formatDay(invoice.issueDate)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Due</dt>
          <dd className="font-medium">{formatDay(invoice.dueDate)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Resident</dt>
          <dd className="font-medium">
            <Link
              href={`/o/${ctx.orgSlug}/residents/${invoice.residentId}`}
              className="text-primary underline-offset-4 hover:underline"
            >
              {invoice.residentName}
            </Link>
          </dd>
        </div>
        {invoice.snapshot.provenance ? (
          <div className="sm:col-span-3">
            <dt className="text-muted-foreground">Carried over from</dt>
            <dd className="font-medium">
              {invoice.snapshot.provenance.source}, as of{" "}
              {formatDay(invoice.snapshot.provenance.cutoverDate)}.{" "}
              {invoice.snapshot.provenance.batchNote}
              {invoice.snapshot.provenance.rowNote ? ` ${invoice.snapshot.provenance.rowNote}` : ""}
            </dd>
          </div>
        ) : null}
        {invoice.adjustsInvoiceId ? (
          <div className="sm:col-span-3">
            <dt className="text-muted-foreground">Adjusts</dt>
            <dd className="font-medium">
              <Link
                href={`${base}/invoices/${invoice.adjustsInvoiceId}`}
                className="text-primary underline-offset-4 hover:underline"
              >
                {invoice.adjustsNumber}
              </Link>
            </dd>
          </div>
        ) : null}
        {invoice.status === "void" && invoice.voidedAt ? (
          <div className="sm:col-span-3">
            <dt className="text-muted-foreground">Voided</dt>
            <dd className="font-medium">
              {formatInstant(invoice.voidedAt)}
              {invoice.voidReason ? `: ${invoice.voidReason}` : ""}
            </dd>
          </div>
        ) : null}
      </dl>

      <section aria-labelledby="lines">
        <h2 id="lines" className="font-heading text-xl font-semibold">
          Lines
        </h2>
        <div className={`${tableClasses.panel} mt-4`}>
          <table className={tableClasses.table}>
            <thead className={tableClasses.head}>
              <tr>
                <th scope="col" className={tableClasses.th}>
                  Description
                </th>
                <th scope="col" className={tableClasses.th}>
                  Kind
                </th>
                <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {invoice.lines.map((line) => (
                <tr key={line.id} className={tableClasses.row}>
                  <td className={tableClasses.cell}>
                    {line.description}
                    {line.capped ? (
                      <span className="block text-muted-foreground">
                        Capped: discounts can&apos;t exceed the charges on one invoice.
                      </span>
                    ) : null}
                  </td>
                  <td className={tableClasses.cell}>
                    {LINE_KIND_LABELS[line.kind as keyof typeof LINE_KIND_LABELS] ?? line.kind}
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {formatPaise(line.amountPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={2} className={`${tableClasses.th} text-right`}>
                  Total
                </th>
                <td className={`${tableClasses.cell} ${tableClasses.numeric} font-semibold`}>
                  {formatPaise(invoice.totalPaise)}
                </td>
              </tr>
              {invoice.adjustments.some((a) => a.status !== "void") ? (
                <tr>
                  <th scope="row" colSpan={2} className={`${tableClasses.th} text-right`}>
                    Total with adjustments
                  </th>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric} font-semibold`}>
                    {formatPaise(invoice.adjustedTotalPaise)}
                  </td>
                </tr>
              ) : null}
              <tr>
                <th scope="row" colSpan={2} className={`${tableClasses.th} text-right`}>
                  Amount due
                </th>
                <td className={`${tableClasses.cell} ${tableClasses.numeric} font-semibold`}>
                  {invoice.status === "void" || invoice.kind === "adjustment"
                    ? "—"
                    : formatPaise(invoice.amountDuePaise)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <InvoiceAllocations orgSlug={ctx.orgSlug} allocations={allocations} />

      {invoice.adjustments.length > 0 ? (
        <section aria-labelledby="adjustments">
          <h2 id="adjustments" className="font-heading text-xl font-semibold">
            Adjustments
          </h2>
          <ul className="mt-4 flex flex-col gap-2 text-sm">
            {invoice.adjustments.map((adjustment) => (
              <li key={adjustment.id} className="rounded-panel border bg-card p-4">
                <Link
                  href={`${base}/invoices/${adjustment.id}`}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {adjustment.number}
                </Link>{" "}
                · {ADJUSTMENT_REASON_LABELS[adjustment.reason]} ·{" "}
                {formatPaise(adjustment.totalPaise)}
                {adjustment.status === "void" ? " (void)" : ""} · {formatDay(adjustment.issueDate)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {reminders ? (
        <ReminderPanel
          log={reminders}
          retry={
            roleAllows(ctx.role, "billing.invoice") ? (
              <RetryReminders
                orgSlug={ctx.orgSlug}
                invoiceId={invoice.id}
                retryable={reminders.retryable}
                label="Retry failed reminder emails"
                retry={retryReminderEmailsAction}
              />
            ) : null
          }
        />
      ) : null}
    </div>
  );
}
