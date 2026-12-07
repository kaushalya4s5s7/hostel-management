import type { Metadata } from "next";
import Link from "next/link";
import { formatPaise } from "@/lib/money";
import { PAYMENT_METHOD_LABELS } from "@/lib/payments/labels";
import { formatDay } from "@/lib/stays";
import { getPortalCtx } from "@/server/identity";
import { listOwnReceipts } from "@/server/payments";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Receipts" };
}

const linkClass =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** The resident's own receipts, newest first, with a download link each (F15.1). */
export default async function PortalReceiptsPage({ searchParams }: PageProps<"/portal/receipts">) {
  const query = await searchParams;
  const raw = typeof query.page === "string" ? Number(query.page) : 1;
  const ctx = await getPortalCtx();
  const result = await listOwnReceipts(ctx, {
    page: Number.isInteger(raw) && raw >= 1 && raw <= 10_000 ? raw : 1,
  });
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  return (
    <>
      <Link href="/portal/payments" className={linkClass}>
        ← Payments
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight">Receipts</h1>
      {result.rows.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed bg-card p-5">
          <p className="font-medium">No receipts yet.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            A receipt appears here after each payment.
          </p>
        </div>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {result.rows.map((receipt) => (
            <li key={receipt.id} className="rounded-lg border bg-card p-4">
              <p className="font-medium">{receipt.receiptNumber}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {formatDay(receipt.receivedOn)} · {PAYMENT_METHOD_LABELS[receipt.method]} ·{" "}
                <strong className="tabular-nums">{formatPaise(receipt.amountPaise)}</strong>
              </p>
              {receipt.invoiceNumbers.length > 0 ? (
                <p className="mt-1 text-sm break-words">
                  Paid: {receipt.invoiceNumbers.join(", ")}
                </p>
              ) : null}
              <a href={`/api/receipts/${receipt.id}/pdf?org=${ctx.orgSlug}`} className={linkClass}>
                Download receipt
              </a>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <nav aria-label="Pages" className="mt-4 flex gap-4">
          {result.page > 1 ? (
            <Link href={`/portal/receipts?page=${result.page - 1}`} className={linkClass}>
              Newer
            </Link>
          ) : null}
          {result.page < pages ? (
            <Link href={`/portal/receipts?page=${result.page + 1}`} className={linkClass}>
              Older
            </Link>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
