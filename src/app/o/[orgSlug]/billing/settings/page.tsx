import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { ChargeTemplates } from "@/components/billing/charge-templates";
import { CycleStartForm } from "@/components/billing/cycle-start-form";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { formatPaise } from "@/lib/money";
import { listBillingProperties, listChargeTemplates } from "@/server/billing";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../properties/page-guard";
import {
  archiveChargeTemplateAction,
  setBillingSettingsAction,
  upsertChargeTemplateAction,
} from "../actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "billing.configure")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/billing/settings">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Billing settings" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/**
 * Billing settings (`billing.configure`): per property, the cycle start month (editable) next
 * to the billing day, grace days and late fee, which belong to the property's own settings.
 */
export default async function BillingSettingsPage({
  params,
}: PageProps<"/o/[orgSlug]/billing/settings">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const properties = (await orNotFound(listBillingProperties(ctx))).filter(
    (property) => property.status === "active",
  );
  const templates = await orNotFound(listChargeTemplates(ctx));
  const base = `/o/${ctx.orgSlug}/billing`;
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Billing
        </Link>
        <PageHeader
          className="mt-2"
          title="Billing settings"
          subtitle="How periods are counted for each property. Changes apply to runs started afterwards."
        />
      </div>
      {properties.length === 0 ? (
        <EmptyState title="No properties yet">Add a property to set up its billing.</EmptyState>
      ) : (
        properties.map((property) => (
          <section
            key={property.id}
            aria-labelledby={`p-${property.id}`}
            className="flex flex-col gap-4 rounded-panel border bg-card p-6"
          >
            <h2 id={`p-${property.id}`} className="font-heading text-xl font-semibold">
              {property.name}
            </h2>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">Billing day</dt>
                <dd className="font-medium">{property.billingDay}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Grace days</dt>
                <dd className="font-medium">{property.graceDays}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Late fee</dt>
                <dd className="font-medium">
                  {property.lateFeePaise > 0 ? formatPaise(property.lateFeePaise) : "None"}
                </dd>
              </div>
            </dl>
            <p className="text-sm text-muted-foreground">
              These three are set in the property&apos;s own settings.{" "}
              <Link
                href={`/o/${ctx.orgSlug}/properties/${property.id}/settings`}
                className="text-primary underline-offset-4 hover:underline"
              >
                Open property settings
              </Link>
            </p>
            <CycleStartForm
              orgSlug={ctx.orgSlug}
              propertyId={property.id}
              propertyName={property.name}
              current={property.cycleStartMonth}
              save={setBillingSettingsAction}
            />
            <h3 className="mt-2 font-heading text-lg font-semibold">Charge templates</h3>
            <p className="-mt-2 text-sm text-muted-foreground">
              Fees, extras, discounts and concessions you attach to a stay, billed every month like
              rent from the day they start.
            </p>
            <ChargeTemplates
              orgSlug={ctx.orgSlug}
              propertyId={property.id}
              templates={templates.filter((template) => template.propertyId === property.id)}
              save={upsertChargeTemplateAction}
              archive={archiveChargeTemplateAction}
            />
          </section>
        ))
      )}
    </div>
  );
}
