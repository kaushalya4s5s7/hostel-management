import type { Metadata } from "next";
import Link from "next/link";
import { Building2, ChevronRight } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { StatTile } from "@/components/layout/stat-tile";
import { WelcomeBanner } from "@/components/layout/welcome-banner";
import { Button } from "@/components/ui/button";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { getPageCtx, getPageUser, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
// dashboard-and-reports
import { TodayBlock } from "@/components/reports/today-block";
import { propertyParam } from "@/lib/reports/params";
import { commandCentre, holdsAll } from "@/server/reports";
import { orNotFound } from "./properties/page-guard";

/**
 * Behind the same check as the page (retro R15): for a non-member the title must not name the
 * organisation, so the 404 is the same as for a slug that doesn't exist (AC8).
 */
export async function generateMetadata({ params }: PageProps<"/o/[orgSlug]">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  return { title: ctx.orgName };
}

/** "Good morning" / "Good afternoon" / "Good evening" by the hour in the organisation's zone. */
function greetingFor(now: Date, timeZone: string): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(now),
  );
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

/**
 * An organisation's Overview: a welcome banner, three counts and the properties list, with the
 * next steps that still apply (from what `listProperties` and the role already tell us). Steps
 * link only to what the role may use.
 */
export default async function OverviewPage({ params, searchParams }: PageProps<"/o/[orgSlug]">) {
  const ctx = await getPageCtx((await params).orgSlug);
  const user = await getPageUser();
  const canManageStaff = roleAllows(ctx.role, "staff.manage");
  const canManageProperties = roleAllows(ctx.role, "property.manage");
  const { properties, totals } = await listProperties(ctx);
  // dashboard-and-reports: the command centre, for roles that hold `report.operations`.
  const centre = holdsAll(ctx, ["report.operations"])
    ? await orNotFound(commandCentre(ctx, { propertyId: propertyParam(await searchParams) }))
    : null;
  const firstName = user.name.trim().split(/\s+/)[0] ?? "";
  const greeting = `${greetingFor(new Date(), DEFAULT_TIME_ZONE)}${firstName ? `, ${firstName}` : ""}`;
  const steps = [
    ...(properties.length === 0 && canManageProperties
      ? [
          {
            title: "Add your first property",
            detail: "Properties hold your rooms and beds, and the rules for notice and billing.",
            href: `/o/${ctx.orgSlug}/properties/new`,
            action: "Add a property",
          },
        ]
      : []),
    {
      title: "Secure your account",
      detail: "Check your password and the devices you are signed in on.",
      href: "/account/security",
      action: "Open account security",
    },
    ...(canManageStaff
      ? [
          {
            title: "Invite your staff",
            detail: "Wardens, accountants and maintenance staff each get their own sign-in.",
            href: `/o/${ctx.orgSlug}/staff`,
            action: "Go to Staff",
          },
        ]
      : []),
  ];

  const bannerAction =
    properties.length === 0 ? (
      canManageProperties ? (
        <Button asChild size="lg">
          <Link href={`/o/${ctx.orgSlug}/properties/new`}>Add a property</Link>
        </Button>
      ) : null
    ) : (
      <Button asChild size="lg">
        <Link href={`/o/${ctx.orgSlug}/properties`}>Open properties</Link>
      </Button>
    );

  return (
    <div className="flex flex-col gap-8">
      <h1 className="sr-only">Overview</h1>
      <WelcomeBanner greeting={greeting} orgName={ctx.orgName} action={bannerAction} />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile label="Properties" value={properties.length} />
        <StatTile label="Physical beds" value={totals.physicalBeds} />
        <StatTile
          label="Sellable beds"
          value={totals.sellableBeds}
          hint="Beds that are ready to let"
        />
      </div>

      {centre && properties.length > 0 ? (
        <TodayBlock orgSlug={ctx.orgSlug} centre={centre} />
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-labelledby="boards-heading" className="flex flex-col gap-3">
          <h2 id="boards-heading" className="font-heading text-xl font-semibold">
            Your properties
          </h2>
          {properties.length > 0 ? (
            <ul className="overflow-hidden rounded-panel border bg-card">
              {properties.map((property) => (
                <li key={property.id} className="border-b last:border-b-0">
                  <Link
                    href={`/o/${ctx.orgSlug}/properties/${property.id}`}
                    className="flex min-h-14 items-center justify-between gap-4 px-5 py-3 transition-colors duration-150 hover:bg-muted/60"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">
                        {property.name} ({property.code})
                      </span>
                      <span className="text-[13px] text-muted-foreground">
                        {property.physicalBeds} beds, {property.sellableBeds} sellable
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-sm text-primary">
                      <span className="max-sm:sr-only">Open the board</span>
                      <ChevronRight aria-hidden="true" className="size-4" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Building2 />} title="No properties yet" headingLevel={3}>
              Beds, residents and dues for {ctx.orgName} will show here once a property is added.
            </EmptyState>
          )}
        </section>

        <section aria-labelledby="steps-heading" className="flex flex-col gap-3">
          <h2 id="steps-heading" className="font-heading text-xl font-semibold">
            Next steps
          </h2>
          <ol className="flex flex-col gap-3">
            {steps.map((step, index) => (
              <li key={step.href} className="flex gap-4 rounded-panel border bg-card p-5">
                <span
                  aria-hidden="true"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent font-heading text-sm font-semibold text-accent-foreground"
                >
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <h3 className="font-medium">{step.title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{step.detail}</p>
                  <Link
                    href={step.href}
                    className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {step.action}
                  </Link>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
