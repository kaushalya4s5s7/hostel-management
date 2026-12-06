import type { Metadata } from "next";
import Link from "next/link";
import { getPageCtx, roleAllows } from "@/server/identity";

/**
 * Behind the same check as the page (retro R15): for a non-member the title must not name the
 * organisation, so the 404 is the same as for a slug that doesn't exist (AC8).
 */
export async function generateMetadata({ params }: PageProps<"/o/[orgSlug]">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  return { title: ctx.orgName };
}

/**
 * An organisation's Overview: a placeholder with next steps until the dashboards of later
 * features (properties, occupancy, dues) fill it. Steps link only to what the role may use.
 */
export default async function OverviewPage({ params }: PageProps<"/o/[orgSlug]">) {
  const ctx = await getPageCtx((await params).orgSlug);
  const canManageStaff = roleAllows(ctx.role, "staff.manage");
  const steps = [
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

  return (
    <div className="max-w-3xl">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Overview</h1>
      <p className="mt-2 text-muted-foreground">
        Beds, residents and dues for {ctx.orgName} will show here once properties are added. Until
        then, start with these.
      </p>
      <ol className="mt-8 flex flex-col gap-3">
        {steps.map((step, index) => (
          <li key={step.href} className="flex gap-4 rounded-lg border bg-card p-4 sm:p-5">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-primary font-heading font-semibold text-primary"
            >
              {index + 1}
            </span>
            <div className="min-w-0">
              <h2 className="font-semibold">{step.title}</h2>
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
    </div>
  );
}
