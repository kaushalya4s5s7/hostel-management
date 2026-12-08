import Link from "next/link";
import { tableClasses } from "@/components/layout/table-classes";
import { formatInstant } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import type { InvoiceAllocationView } from "@/server/payments";

/**
 * The payments applied to an invoice (F9.2): receipt, amount and, for a released one, when and
 * why. An amount a settlement took from the deposit (ADR-033) has no receipt and says so. Shown on the invoice page next to the amount due.
 */
export function InvoiceAllocations({
  orgSlug,
  allocations,
}: {
  orgSlug: string;
  allocations: readonly InvoiceAllocationView[];
}) {
  if (allocations.length === 0) return null;
  return (
    <section aria-labelledby="payments">
      <h2 id="payments" className="font-heading text-xl font-semibold">
        Payments
      </h2>
      <div className={`${tableClasses.panel} mt-4`}>
        <table className={tableClasses.table}>
          <thead className={tableClasses.head}>
            <tr>
              <th scope="col" className={tableClasses.th}>
                Receipt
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
            {allocations.map((allocation) => (
              <tr key={allocation.allocationId} className={tableClasses.row}>
                <td className={tableClasses.cell}>
                  {allocation.paymentId ? (
                    <Link
                      href={`/o/${orgSlug}/payments/${allocation.paymentId}`}
                      className="font-medium text-primary underline-offset-4 hover:underline"
                    >
                      {allocation.receiptNumber ?? "Payment"}
                    </Link>
                  ) : (
                    "From the deposit (settlement)"
                  )}
                </td>
                <td className={tableClasses.cell}>
                  {allocation.releasedAt
                    ? `Released ${formatInstant(allocation.releasedAt)}`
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
    </section>
  );
}
