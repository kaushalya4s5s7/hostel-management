import type { Metadata } from "next";
import { House } from "lucide-react";
import Link from "next/link";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { formatPaise } from "@/lib/money";
import { BILLING_CYCLE_LABELS, formatDay } from "@/lib/stays";
import { ownStay } from "@/server/allocation";
import { getOwnResident, lastStayProperty, ownResidentId } from "@/server/residents";
import { PageHeader } from "@/components/layout/page-header";
import { AccessEnded } from "@/components/portal/access-ended";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx({ allowEnded: true });
  return { title: "Home" };
}

/**
 * The resident portal's home: the resident's own expected arrival or bed (FR-15 room details),
 * and a placeholder until they have one. Dues and requests join it with later features.
 */
export default async function PortalHomePage() {
  const ctx = await getPortalCtx({ allowEnded: true });
  if (ctx.portalAccess === "ended") {
    return (
      <AccessEnded
        orgName={ctx.orgName}
        endedOn={ctx.portalAccessUntil ?? null}
        property={await lastStayProperty(ctx)}
      />
    );
  }
  const former = ctx.portalAccess === "former";
  const resident = await getOwnResident(ctx, { residentId: await ownResidentId(ctx) }).catch(
    (error: unknown) => {
      if (error instanceof AppError && error.code === "NOT_FOUND") return null;
      throw error;
    },
  );
  const stay = resident ? await ownStay(ctx, { residentId: resident.id }) : null;
  return (
    <>
      <PageHeader title="Home" />
      {resident && !former && resident.onboardingStatus !== "submitted" ? (
        <div className="mt-6 rounded-panel border bg-card p-5">
          <p className="font-medium">Finish your registration</p>
          <p className="mt-1 text-sm text-muted-foreground">
            It takes a few minutes, and your progress is saved.
          </p>
          <Link
            href="/portal/onboarding"
            className="mt-3 inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
          >
            {resident.stepsDone > 0 ? "Continue" : "Start"}
          </Link>
        </div>
      ) : null}
      {stay ? (
        <section
          aria-labelledby="your-bed"
          className="mt-6 flex gap-4 rounded-panel border bg-card p-5"
        >
          <House aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-primary" />
          <div>
            <h2 id="your-bed" className="font-medium">
              {stay.phase === "expected"
                ? `Your bed from ${formatDay(stay.startDate)}`
                : "Your bed"}
            </h2>
            <p className="mt-1 text-sm">
              {stay.propertyName}, room {stay.roomNumber}, bed {stay.bedCode}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {stay.phase === "checked_in" ? `Since ${formatDay(stay.startDate)}. ` : ""}
              {formatPaise(stay.monthlyRatePaise)} a month,{" "}
              {BILLING_CYCLE_LABELS[stay.billingCycle].toLowerCase()} billing.
            </p>
          </div>
        </section>
      ) : (
        <div className="mt-6 flex gap-4 rounded-panel border border-dashed bg-card p-5">
          <House aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-primary" />
          <div>
            <p className="font-medium">Your hostel will appear here.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Once {ctx.orgName} adds you to a bed, you will see your room, your dues and your
              requests on this page.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
