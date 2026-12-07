import Link from "next/link";
import { INVOICE_KIND_LABELS, INVOICE_STATUS_LABELS } from "@/lib/billing/labels";
import { addDays } from "@/lib/billing/dates";
import { CHARGE_KIND_LABELS, takesOff } from "@/lib/billing/charges";
import { propertyDate, DEFAULT_TIME_ZONE } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import { getResidentBilling } from "@/server/billing";
import { getPageCtx } from "@/server/identity";
import { orNotFound } from "@/app/o/[orgSlug]/properties/page-guard";
import { addStayChargeAction, endStayChargeAction } from "@/app/o/[orgSlug]/billing/actions";
import { Badge } from "@/components/ui/badge";
import { AddStayChargeForm, EndStayChargeForm } from "./stay-charge-forms";

/**
 * The "Billing" panel of the resident page (F7.2, `ledger.view`): the recurring charges of their
 * current stays, what each stay is invoiced up to, and their invoices. Add and end controls only
 * for `billing.configure`. The page shows it to holders of `ledger.view`.
 */
export async function ResidentBilling({
  orgSlug,
  residentId,
}: {
  orgSlug: string;
  residentId: string;
}) {
  const ctx = await getPageCtx(orgSlug);
  const billing = await orNotFound(getResidentBilling(ctx, { residentId }));
  const today = propertyDate(new Date(), DEFAULT_TIME_ZONE);
  const base = `/o/${ctx.orgSlug}/billing`;
  return (
    <section aria-labelledby="billing" className="mt-12">
      <h2 id="billing" className="font-heading text-xl font-semibold">
        Billing
      </h2>

      {billing.stays.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No current stay, so no recurring charges. They appear once a bed is assigned.
        </p>
      ) : (
        billing.stays.map((stay) => (
          <div key={stay.stayId} className="mt-4 rounded-xl border bg-card p-4">
            <p className="font-medium">
              {stay.propertyName} · {stay.bedLabel}
              {stay.expected ? (
                <Badge variant="outline" className="ml-2">
                  Expected
                </Badge>
              ) : null}
            </p>
            <p className="text-sm text-muted-foreground">
              Rent {formatPaise(stay.monthlyRatePaise)} a month ·{" "}
              {stay.billedThrough
                ? `invoiced up to ${formatDay(stay.billedThrough)}`
                : "not invoiced yet"}
            </p>
            {stay.charges.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">
                No recurring charges on this stay.
              </p>
            ) : (
              <ul className="mt-3 flex flex-col gap-3 text-sm">
                {stay.charges.map((charge) => (
                  <li key={charge.id} className="rounded-lg border p-3">
                    <p className="break-words">
                      <span className="font-medium">{charge.description}</span>{" "}
                      <Badge variant="secondary">{CHARGE_KIND_LABELS[charge.kind]}</Badge>{" "}
                      {takesOff(charge.kind) ? "−" : ""}
                      {formatPaise(charge.monthlyPaise)} a month
                    </p>
                    <p className="text-muted-foreground">
                      From {formatDay(charge.effectiveFrom)}
                      {charge.effectiveTo
                        ? ` to ${formatDay(addDays(charge.effectiveTo, -1))}`
                        : ", no end date"}
                    </p>
                    {billing.can.configure && charge.effectiveTo === null ? (
                      <div className="mt-2">
                        <EndStayChargeForm
                          orgSlug={ctx.orgSlug}
                          stayChargeId={charge.id}
                          minDate={addDays(charge.effectiveFrom, 1)}
                          end={endStayChargeAction}
                        />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {billing.can.configure ? (
              <AddStayChargeForm
                orgSlug={ctx.orgSlug}
                stayId={stay.stayId}
                billedThrough={stay.billedThrough}
                templates={billing.templates.filter((t) => t.propertyId === stay.propertyId)}
                today={today}
                add={addStayChargeAction}
              />
            ) : null}
          </div>
        ))
      )}

      <h3 className="mt-8 font-heading text-lg font-semibold">Invoices</h3>
      {billing.invoices.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No invoices yet.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {billing.invoices.map((invoice) => (
            <li
              key={invoice.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3"
            >
              <span className="min-w-0">
                <Link
                  href={`${base}/invoices/${invoice.id}`}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {invoice.number}
                </Link>{" "}
                · {INVOICE_KIND_LABELS[invoice.kind]}
                {invoice.periodStart ? ` · from ${formatDay(invoice.periodStart)}` : ""}
              </span>
              <span className="tabular-nums">
                <a
                  href={`/api/invoices/${invoice.id}/pdf?org=${ctx.orgSlug}`}
                  className="mr-3 text-primary underline-offset-4 hover:underline"
                >
                  PDF
                </a>
                {formatPaise(invoice.totalPaise)}{" "}
                <Badge variant={invoice.status === "void" ? "outline" : "secondary"}>
                  {INVOICE_STATUS_LABELS[invoice.status]}
                </Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
