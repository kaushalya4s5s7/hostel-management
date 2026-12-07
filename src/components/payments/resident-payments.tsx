import Link from "next/link";
import { formatPaise } from "@/lib/money";
import { PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS } from "@/lib/payments/labels";
import { formatDay } from "@/lib/stays";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listPayments } from "@/server/payments";
import { orNotFound } from "@/app/o/[orgSlug]/properties/page-guard";
import { buttonVariants } from "@/components/ui/button";

/**
 * The "Payments" panel of the resident page (F8.2, `ledger.view`): their latest payments with
 * receipts, and "Record payment" for `payment.record`. The page shows it to holders of
 * `ledger.view`.
 */
export async function ResidentPayments({
  orgSlug,
  residentId,
}: {
  orgSlug: string;
  residentId: string;
}) {
  const ctx = await getPageCtx(orgSlug);
  const list = await orNotFound(listPayments(ctx, { residentId }));
  const base = `/o/${ctx.orgSlug}/payments`;
  return (
    <section aria-labelledby="payments" className="mt-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="payments" className="font-heading text-xl font-semibold">
          Payments
        </h2>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/o/${ctx.orgSlug}/residents/${residentId}/statement`}
            className={buttonVariants({ variant: "outline" })}
          >
            Statement
          </Link>
          {roleAllows(ctx.role, "payment.record") ? (
            <Link href={`${base}/new`} className={buttonVariants({ variant: "outline" })}>
              Record payment
            </Link>
          ) : null}
        </div>
      </div>
      {list.payments.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No payments yet.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-2 text-sm">
          {list.payments.map((payment) => (
            <li key={payment.id} className="rounded-panel border bg-card p-4">
              <Link
                href={`${base}/${payment.id}`}
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                {payment.receiptNumber ?? "No receipt yet"}
              </Link>{" "}
              · {PAYMENT_METHOD_LABELS[payment.method]} · {formatPaise(payment.amountPaise)} ·{" "}
              {PAYMENT_STATUS_LABELS[payment.status]}
              {payment.receivedOn ? ` · ${formatDay(payment.receivedOn)}` : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
