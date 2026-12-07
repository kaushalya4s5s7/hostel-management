import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { RecordPaymentForm } from "@/components/payments/record-payment-form";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { systemClock } from "@/server/adapters/clock";
import { getPageCtx, roleAllows } from "@/server/identity";
import { previewAllocation, searchPayableResidents } from "@/server/payments";
import { orNotFound } from "../../properties/page-guard";
import { previewAllocationAction, recordOfflinePaymentAction } from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "payment.record")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/payments/new">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Record payment" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

/**
 * Record a payment (F8.1, `payment.record`): pick the resident (search within your properties),
 * then fill in the amount, how it was paid and which invoices it pays. Plain GET links, so the
 * search works without JavaScript.
 */
export default async function NewPaymentPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/payments/new">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const base = `/o/${ctx.orgSlug}/payments`;
  const q = text(query.q);
  const residents = await orNotFound(searchPayableResidents(ctx, { q: q || undefined }));
  const chosen = residents.find(
    (r) => r.residentId === text(query.resident) && r.propertyId === text(query.property),
  );
  const initial = chosen
    ? await orNotFound(
        previewAllocation(ctx, { residentId: chosen.residentId, propertyId: chosen.propertyId }),
      )
    : null;

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Payments
        </Link>
        <PageHeader
          className="mt-2"
          title="Record payment"
          subtitle="Cash, a bank transfer or UPI paid to you directly. It is received at once."
        />
      </div>
      {chosen && initial ? (
        <>
          <p className="text-sm">
            From <strong>{chosen.name}</strong> at {chosen.propertyName}.{" "}
            <Link href={`${base}/new`} className={LINK_CLASS}>
              Pick someone else
            </Link>
          </p>
          <RecordPaymentForm
            orgSlug={ctx.orgSlug}
            residentId={chosen.residentId}
            propertyId={chosen.propertyId}
            today={propertyDate(systemClock.now(), DEFAULT_TIME_ZONE)}
            initial={initial}
            record={recordOfflinePaymentAction}
            preview={previewAllocationAction}
          />
        </>
      ) : (
        <section aria-labelledby="who">
          <h2 id="who" className="font-heading text-xl font-semibold">
            Who paid?
          </h2>
          <form method="get" className="mt-4 flex flex-wrap items-end gap-3">
            <div className="flex min-w-56 flex-1 flex-col gap-2">
              <Label htmlFor="q">Resident&apos;s name</Label>
              <input
                id="q"
                name="q"
                type="search"
                defaultValue={q}
                className="h-11 w-full rounded-xl border border-input bg-card px-3.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
              />
            </div>
            <button type="submit" className={buttonVariants({ variant: "secondary" })}>
              Search
            </button>
          </form>
          {residents.length === 0 ? (
            <EmptyState title="No residents found" className="mt-6">
              Only residents who have checked in at one of your properties can pay.
            </EmptyState>
          ) : (
            <ul className="mt-6 flex flex-col gap-2">
              {residents.map((resident) => (
                <li key={`${resident.residentId}-${resident.propertyId}`}>
                  <Link
                    href={`${base}/new?resident=${resident.residentId}&property=${resident.propertyId}`}
                    className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-2 text-sm hover:bg-muted/50"
                  >
                    <span className="font-medium">{resident.name}</span>
                    <span className="text-muted-foreground">{resident.propertyName}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
