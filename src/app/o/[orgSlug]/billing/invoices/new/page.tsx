import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { AdhocForm } from "@/components/billing/adhoc-form";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { DEFAULT_TIME_ZONE, propertyDate } from "@/lib/dates";
import { listChargeTemplates, searchBillableResidents } from "@/server/billing";
import { systemClock } from "@/server/adapters/clock";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../../properties/page-guard";
import { issueAdhocInvoiceAction } from "../../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "billing.invoice")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/billing/invoices/new">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "New invoice" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

/**
 * A one-off invoice (F7.2, `billing.invoice`): pick the resident (search within your
 * properties), then fill in the lines. Plain GET links, so the search works without JavaScript.
 */
export default async function NewInvoicePage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/billing/invoices/new">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const base = `/o/${ctx.orgSlug}/billing`;
  const q = text(query.q);
  const residents = await orNotFound(searchBillableResidents(ctx, { q: q || undefined }));
  const chosen = residents.find(
    (r) => r.residentId === text(query.resident) && r.propertyId === text(query.property),
  );
  const templates = chosen
    ? (await orNotFound(listChargeTemplates(ctx))).filter(
        (t) => !t.archived && t.propertyId === chosen.propertyId,
      )
    : [];

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Billing
        </Link>
        <PageHeader
          className="mt-2"
          title="New invoice"
          subtitle="A one-off invoice for a resident, issued at once."
        />
      </div>
      {chosen ? (
        <>
          <p className="text-sm">
            For <strong>{chosen.name}</strong> at {chosen.propertyName}.{" "}
            <Link href={`${base}/invoices/new`} className={LINK_CLASS}>
              Pick someone else
            </Link>
          </p>
          <AdhocForm
            orgSlug={ctx.orgSlug}
            residentId={chosen.residentId}
            propertyId={chosen.propertyId}
            templates={templates}
            today={propertyDate(systemClock.now(), DEFAULT_TIME_ZONE)}
            issue={issueAdhocInvoiceAction}
          />
        </>
      ) : (
        <section aria-labelledby="who">
          <h2 id="who" className="font-heading text-xl font-semibold">
            Who is it for?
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
              Only residents who have checked in at one of your properties can be invoiced.
            </EmptyState>
          ) : (
            <ul className="mt-6 flex flex-col gap-2">
              {residents.map((resident) => (
                <li key={`${resident.residentId}-${resident.propertyId}`}>
                  <Link
                    href={`${base}/invoices/new?resident=${resident.residentId}&property=${resident.propertyId}`}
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
