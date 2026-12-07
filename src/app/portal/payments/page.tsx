import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { formatPaise } from "@/lib/money";
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  PROOF_STATUS_LABELS,
} from "@/lib/payments/labels";
import { formatDay } from "@/lib/stays";
import { getPortalCtx } from "@/server/identity";
import { getOwnPayments } from "@/server/payments";
import { PayNow } from "@/components/payments/pay-now";
import { ClaimForm } from "@/components/payments/claim-form";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { systemClock } from "@/server/adapters/clock";
import { env } from "@/server/env";
import {
  confirmProofUploadAction,
  requestProofUploadAction,
  startOnlinePaymentAction,
  submitPaymentClaimAction,
} from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Payments" };
}

/**
 * The resident's payments (FR-15, F8, F9.1): dues, credit and deposit held at the top, their
 * payments with receipt downloads and the statement. Only their own records.
 */
export default async function PortalPaymentsPage({ searchParams }: PageProps<"/portal/payments">) {
  const query = await searchParams;
  const invoiceId = typeof query.invoice === "string" ? query.invoice : undefined;
  const ctx = await getPortalCtx();
  const overview = await getOwnPayments(ctx);
  const today = propertyDate(systemClock.now(), DEFAULT_TIME_ZONE);
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Payments</h1>
      <dl className="mt-6 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border bg-card p-4">
          <dt className="text-sm text-muted-foreground">Dues</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">
            {formatPaise(overview.duesPaise)}
          </dd>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <dt className="text-sm text-muted-foreground">Credit</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">
            {formatPaise(overview.creditPaise)}
          </dd>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <dt className="text-sm text-muted-foreground">Deposit held</dt>
          <dd className="font-heading text-2xl font-semibold tabular-nums">
            {formatPaise(overview.depositHeldPaise)}
          </dd>
        </div>
      </dl>
      <PayNow
        invoices={overview.payable}
        initialInvoiceId={invoiceId}
        start={startOnlinePaymentAction}
      />
      <ClaimForm
        today={propertyDate(systemClock.now(), DEFAULT_TIME_ZONE)}
        maxBytes={env().MAX_UPLOAD_BYTES}
        requestUpload={requestProofUploadAction}
        confirmUpload={confirmProofUploadAction}
        submit={submitPaymentClaimAction}
      />
      {overview.payable.length === 0 ? (
        <p className="mt-6 rounded-lg border bg-card p-4 font-medium">You&apos;re all paid up.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-1 text-sm">
          {overview.payable.map((invoice) => (
            <li key={invoice.id}>
              <Link
                href={`/portal/invoices/${invoice.id}`}
                className="inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline"
              >
                {invoice.number}
              </Link>{" "}
              due {formatDay(invoice.dueDate)}
              {invoice.dueDate < today ? <strong> · Overdue</strong> : null}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 flex flex-wrap gap-3">
        <Link href="/portal/invoices" className={buttonVariants({ variant: "outline" })}>
          All invoices
        </Link>
        <Link href="/portal/receipts" className={buttonVariants({ variant: "outline" })}>
          Receipts
        </Link>
        <Link href="/portal/payments/statement" className={buttonVariants({ variant: "outline" })}>
          Statement
        </Link>
      </p>

      <h2 className="mt-10 font-heading text-xl font-semibold">Your payments</h2>
      {overview.payments.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed bg-card p-5">
          <p className="font-medium">No payments yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Payments you make appear here with a receipt.
          </p>
        </div>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {overview.payments.map((payment) => (
            <li key={payment.id} className="rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link
                  href={`/portal/payments/${payment.id}`}
                  className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
                >
                  {payment.receiptNumber ?? "Payment"}
                </Link>
                <Badge variant={payment.status === "failed" ? "outline" : "secondary"}>
                  {payment.proofStatus === "pending"
                    ? PROOF_STATUS_LABELS.pending
                    : PAYMENT_STATUS_LABELS[payment.status]}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {PAYMENT_METHOD_LABELS[payment.method]} ·{" "}
                {formatDay(payment.receivedOn ?? payment.createdAt.toISOString().slice(0, 10))} ·{" "}
                <strong className="tabular-nums">{formatPaise(payment.amountPaise)}</strong>
              </p>
              {payment.proofStatus === "rejected" && payment.reviewNote ? (
                <p className="mt-2 text-sm">Not accepted: {payment.reviewNote}</p>
              ) : null}
              {payment.receiptNumber ? (
                <p className="mt-2">
                  <a
                    href={`/api/receipts/${payment.id}/pdf?org=${ctx.orgSlug}`}
                    className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
                  >
                    Download receipt
                  </a>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
