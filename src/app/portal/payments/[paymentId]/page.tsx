import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/payments/auto-refresh";
import { Badge } from "@/components/ui/badge";
import { formatInstant } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS } from "@/lib/payments/labels";
import { formatDay } from "@/lib/stays";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { getOwnPayment } from "@/server/payments";

async function load(paymentId: string) {
  const ctx = await getPortalCtx();
  try {
    return { ctx, payment: await getOwnPayment(ctx, { paymentId }) };
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
}

export async function generateMetadata({
  params,
}: PageProps<"/portal/payments/[paymentId]">): Promise<Metadata> {
  const { payment } = await load((await params).paymentId);
  return { title: payment.receiptNumber ?? "Payment" };
}

/** One of the resident's own payments: its status, what it paid, and the receipt. */
export default async function PortalPaymentPage({
  params,
}: PageProps<"/portal/payments/[paymentId]">) {
  const { ctx, payment } = await load((await params).paymentId);
  return (
    <>
      <Link
        href="/portal/payments"
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Payments
      </Link>
      <h1 className="mt-2 flex flex-wrap items-center gap-3 font-heading text-3xl font-semibold tracking-tight">
        {payment.receiptNumber ?? "Payment"}
        <Badge variant={payment.status === "failed" ? "outline" : "secondary"}>
          {PAYMENT_STATUS_LABELS[payment.status]}
        </Badge>
      </h1>
      <AutoRefresh active={payment.status === "pending"} />
      <p aria-live="polite" role="status" className="mt-2 text-sm text-muted-foreground">
        {payment.status === "succeeded"
          ? "Payment received"
          : payment.status === "reversed"
            ? "This payment was reversed."
            : payment.status === "pending"
              ? "We're confirming your payment."
              : "This payment didn't go through."}
      </p>
      {payment.status === "failed" ? (
        <Link
          href="/portal/payments"
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          Try again
        </Link>
      ) : null}
      <dl className="mt-6 grid gap-3 rounded-lg border bg-card p-4 text-sm">
        <div>
          <dt className="text-muted-foreground">Amount</dt>
          <dd className="font-medium tabular-nums">{formatPaise(payment.amountPaise)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Method</dt>
          <dd className="font-medium">{PAYMENT_METHOD_LABELS[payment.method]}</dd>
        </div>
        {payment.receivedOn ? (
          <div>
            <dt className="text-muted-foreground">Received on</dt>
            <dd className="font-medium">{formatDay(payment.receivedOn)}</dd>
          </div>
        ) : null}
        {payment.reversedAt ? (
          <div>
            <dt className="text-muted-foreground">Reversed</dt>
            <dd className="font-medium">{formatInstant(payment.reversedAt)}</dd>
          </div>
        ) : null}
      </dl>
      {payment.snapshot && payment.snapshot.allocations.length > 0 ? (
        <section aria-labelledby="applied" className="mt-6">
          <h2 id="applied" className="font-heading text-xl font-semibold">
            Applied to
          </h2>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {payment.snapshot.allocations.map((allocation) => (
              <li
                key={allocation.invoiceId}
                className="flex justify-between rounded-lg border bg-card p-3"
              >
                <Link
                  href={`/portal/invoices/${allocation.invoiceId}`}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {allocation.invoiceNumber}
                </Link>
                <span className="tabular-nums">{formatPaise(allocation.amountPaise)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {payment.receiptNumber ? (
        <p className="mt-6">
          <a
            href={`/api/receipts/${payment.id}/pdf?org=${ctx.orgSlug}`}
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Download receipt
          </a>
        </p>
      ) : null}
    </>
  );
}
