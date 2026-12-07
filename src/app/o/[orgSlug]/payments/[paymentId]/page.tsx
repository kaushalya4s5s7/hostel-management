import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { ReversePayment } from "@/components/payments/reverse-payment";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { formatInstant } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS } from "@/lib/payments/labels";
import { formatDay } from "@/lib/stays";
import { getPageCtx, roleAllows } from "@/server/identity";
import { getPayment } from "@/server/payments";
import { orNotFound } from "../../properties/page-guard";
import { reversePaymentAction } from "../actions";

async function load(orgSlug: string, paymentId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  const payment = await orNotFound(getPayment(ctx, { paymentId }));
  return { ctx, payment };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/payments/[paymentId]">): Promise<Metadata> {
  const { orgSlug, paymentId } = await params;
  const { payment } = await load(orgSlug, paymentId);
  return { title: payment.receiptNumber ?? "Payment" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** One payment: status, amount, allocations with invoice links, advance credit and the receipt. */
export default async function PaymentPage({
  params,
}: PageProps<"/o/[orgSlug]/payments/[paymentId]">) {
  const { orgSlug, paymentId } = await params;
  const { ctx, payment } = await load(orgSlug, paymentId);
  const base = `/o/${ctx.orgSlug}/payments`;
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Payments
        </Link>
        <PageHeader
          className="mt-2"
          title={
            <span className="flex flex-wrap items-center gap-3">
              {payment.receiptNumber ?? "Payment"}
              <Badge variant={payment.status === "failed" ? "outline" : "secondary"}>
                {PAYMENT_STATUS_LABELS[payment.status]}
              </Badge>
            </span>
          }
          subtitle={`${PAYMENT_METHOD_LABELS[payment.method]} from ${payment.residentName}, ${payment.propertyName}`}
          actions={
            payment.receiptNumber ? (
              <>
                <a
                  href={`/api/receipts/${payment.id}/pdf?org=${ctx.orgSlug}`}
                  className={buttonVariants({ variant: "outline" })}
                >
                  Download receipt
                </a>
                {payment.status === "succeeded" &&
                payment.method !== "online" &&
                roleAllows(ctx.role, "payment.reverse") ? (
                  <ReversePayment
                    orgSlug={ctx.orgSlug}
                    paymentId={payment.id}
                    receiptNumber={payment.receiptNumber}
                    reverse={reversePaymentAction}
                  />
                ) : null}
              </>
            ) : null
          }
        />
      </div>

      <dl className="grid gap-x-8 gap-y-3 rounded-panel border bg-card p-5 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">Amount</dt>
          <dd className="font-medium tabular-nums">{formatPaise(payment.amountPaise)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Received on</dt>
          <dd className="font-medium">
            {payment.receivedOn ? formatDay(payment.receivedOn) : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Resident</dt>
          <dd className="font-medium">
            <Link
              href={`/o/${ctx.orgSlug}/residents/${payment.residentId}`}
              className="text-primary underline-offset-4 hover:underline"
            >
              {payment.residentName}
            </Link>
          </dd>
        </div>
        {payment.reference ? (
          <div>
            <dt className="text-muted-foreground">Reference</dt>
            <dd className="font-medium">{payment.reference}</dd>
          </div>
        ) : null}
        {payment.recordedByName ? (
          <div>
            <dt className="text-muted-foreground">Recorded by</dt>
            <dd className="font-medium">{payment.recordedByName}</dd>
          </div>
        ) : null}
        {payment.note ? (
          <div className="sm:col-span-3">
            <dt className="text-muted-foreground">Note</dt>
            <dd className="font-medium">{payment.note}</dd>
          </div>
        ) : null}
        {payment.status === "reversed" && payment.reversedAt ? (
          <div className="sm:col-span-3">
            <dt className="text-muted-foreground">Reversed</dt>
            <dd className="font-medium">
              {formatInstant(payment.reversedAt)}
              {payment.reverseReason ? `: ${payment.reverseReason}` : ""}
            </dd>
          </div>
        ) : null}
      </dl>

      <section aria-labelledby="allocations">
        <h2 id="allocations" className="font-heading text-xl font-semibold">
          Applied to
        </h2>
        {payment.allocations.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {payment.status === "succeeded"
              ? "Nothing yet: the whole amount is advance credit."
              : "Not applied to any invoice."}
          </p>
        ) : (
          <div className={`${tableClasses.panel} mt-4`}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  <th scope="col" className={tableClasses.th}>
                    Invoice
                  </th>
                  <th scope="col" className={tableClasses.th}>
                    State
                  </th>
                  <th scope="col" className={`${tableClasses.th} ${tableClasses.numeric}`}>
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {payment.allocations.map((allocation) => (
                  <tr key={allocation.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      <Link
                        href={`/o/${ctx.orgSlug}/billing/invoices/${allocation.invoiceId}`}
                        className={LINK_CLASS}
                      >
                        {allocation.invoiceNumber}
                      </Link>
                    </td>
                    <td className={tableClasses.cell}>
                      {allocation.releasedAt
                        ? `Released ${formatInstant(allocation.releasedAt)} (${allocation.releaseReason})`
                        : "Applied"}
                    </td>
                    <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                      {formatPaise(allocation.amountPaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {payment.status === "succeeded" ? (
          <p className="mt-3 text-sm font-medium tabular-nums">
            Advance credit: {formatPaise(payment.creditPaise)}
          </p>
        ) : null}
      </section>
    </div>
  );
}
