import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { UsageBar } from "@/components/subscriptions/usage-bar";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { getPageCtx, roleAllows } from "@/server/identity";
import { planOverview, type EffectiveStatus } from "@/server/subscriptions";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/plan">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  // Under a support access grant the page is not offered (read-only support view): 404.
  if (ctx.support || !roleAllows(ctx.role, "support.open")) notFound();
  return { title: "Plan and usage" };
}

const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: DEFAULT_TIME_ZONE });
const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const STATUS_LABELS: Record<EffectiveStatus, string> = {
  trialing: "Trial",
  active: "Active",
  grace: "Grace period",
  read_only: "Read-only",
  closed: "Closed",
};

/**
 * Plan & usage (F17.1, `support.open`: owner and admin; the page works in every status, so a
 * lapsed organisation still sees where it stands): the plan, status and dates, usage bars and
 * the way to ask for a change.
 */
export default async function PlanPage({ params }: PageProps<"/o/[orgSlug]/plan">) {
  const ctx = await getPageCtx((await params).orgSlug);
  // Under a support access grant the page is not offered (read-only support view): 404.
  if (ctx.support || !roleAllows(ctx.role, "support.open")) notFound();
  const overview = await planOverview(ctx);
  const { plan, status, usage } = overview;

  return (
    <div className="max-w-3xl">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Plan and usage</h1>
      <p className="mt-2 text-muted-foreground">
        What {ctx.orgName} is on, and how much of it you are using.
      </p>

      <section aria-labelledby="plan-heading" className="mt-8 rounded-lg border bg-card p-5">
        <h2 id="plan-heading" className="font-heading text-xl font-semibold">
          {plan.name}{" "}
          <Badge variant="secondary" className="align-middle">
            {STATUS_LABELS[status.status]}
          </Badge>
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {plan.indicativePricePaise === 0
            ? "Free"
            : `${rupees.format(plan.indicativePricePaise / 100)} a month (indicative)`}
          . Up to {plan.maxBeds} beds in {plan.maxProperties}{" "}
          {plan.maxProperties === 1 ? "property" : "properties"}.
        </p>
        <dl className="mt-4 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          {overview.trialEndsAt ? (
            <div>
              <dt className="text-muted-foreground">Trial ends</dt>
              <dd>{date.format(overview.trialEndsAt)}</dd>
            </div>
          ) : null}
          {overview.currentPeriodEnd ? (
            <div>
              <dt className="text-muted-foreground">Current period ends</dt>
              <dd>{date.format(overview.currentPeriodEnd)}</dd>
            </div>
          ) : null}
          {status.readOnlyFrom && status.status !== "read_only" ? (
            <div>
              <dt className="text-muted-foreground">Read-only from</dt>
              <dd>{date.format(status.readOnlyFrom)}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section aria-labelledby="usage-heading" className="mt-8">
        <h2 id="usage-heading" className="font-heading text-xl font-semibold">
          Usage
        </h2>
        <div className="mt-4 flex max-w-md flex-col gap-5">
          <UsageBar label="Beds" used={usage.beds} max={plan.maxBeds} />
          <UsageBar label="Properties" used={usage.properties} max={plan.maxProperties} />
        </div>
      </section>

      <p className="mt-10 text-sm">
        <Link
          href={`/o/${ctx.orgSlug}/support`}
          className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
        >
          Contact us to change plan
        </Link>
      </p>
    </div>
  );
}
