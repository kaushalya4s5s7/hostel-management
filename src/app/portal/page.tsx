import type { Metadata } from "next";
import { BedDouble, FileText, House, MessageSquareWarning, Megaphone, Phone } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { AccessEnded } from "@/components/portal/access-ended";
import { buttonVariants } from "@/components/ui/button";
import { formatInstant } from "@/lib/dates";
import { TICKET_STATUS_LABELS } from "@/lib/maintenance";
import { formatPaise } from "@/lib/money";
import { BILLING_CYCLE_LABELS, formatDay } from "@/lib/stays";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { getOwnPayments } from "@/server/payments";
import { getPortalHome, lastStayProperty, type PortalHome } from "@/server/residents";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx({ allowEnded: true });
  return { title: "Home" };
}

const linkClass =
  "inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline";

const EMPTY: PortalHome = {
  resident: null,
  stay: null,
  complaints: { open: 0, newest: null },
  announcements: [],
};

function BedCard({ stay, former }: { stay: NonNullable<PortalHome["stay"]>; former: boolean }) {
  const where = `${stay.propertyName}, room ${stay.roomNumber}, bed ${stay.bedCode}`;
  return (
    <section aria-labelledby="your-bed" className="flex gap-4 rounded-panel border bg-card p-5">
      <House aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-primary" />
      <div className="min-w-0">
        <h2 id="your-bed" className="font-medium">
          {former || stay.phase === "ended"
            ? `You stayed in room ${stay.roomNumber}, bed ${stay.bedCode}${
                stay.endDate ? ` until ${formatDay(stay.endDate)}` : ""
              }`
            : stay.phase === "expected"
              ? `Your bed from ${formatDay(stay.startDate)}`
              : "Your bed"}
        </h2>
        {former || stay.phase === "ended" ? null : (
          <>
            <p className="mt-1 text-sm break-words">{where}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {stay.phase === "checked_in" ? `Since ${formatDay(stay.startDate)}. ` : ""}
              {formatPaise(stay.monthlyRatePaise)} a month,{" "}
              {BILLING_CYCLE_LABELS[stay.billingCycle].toLowerCase()} billing.
            </p>
          </>
        )}
        <Link href="/portal/room" className={linkClass}>
          My room
        </Link>
      </div>
    </section>
  );
}

/**
 * The resident's Home (F15.1): registration prompt, bed, open complaints, the latest three
 * announcements and quick links, each block only when it has something to show. A former
 * resident gets the former variant (no actions that would be refused); an ended one the
 * access-ended page. The dues card joins with the payments feature.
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
  const home = await getPortalHome(ctx).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "NOT_FOUND") return EMPTY;
    throw error;
  });
  const { resident, stay, complaints, announcements } = home;
  const dues = stay && !former ? await getOwnPayments(ctx).catch(() => null) : null;
  return (
    <>
      <PageHeader title="Home" />
      <div className="mt-6 flex flex-col gap-6">
        {resident && !former && resident.onboardingStatus !== "submitted" ? (
          <div className="rounded-panel border bg-card p-5">
            <p className="font-medium">Finish your registration</p>
            <p className="mt-1 text-sm text-muted-foreground">
              It takes a few minutes, and your progress is saved.
            </p>
            <Link href="/portal/onboarding" className={linkClass}>
              {resident.stepsDone > 0 ? "Continue" : "Start"}
            </Link>
          </div>
        ) : null}
        {stay ? (
          <BedCard stay={stay} former={former} />
        ) : (
          <div className="flex gap-4 rounded-panel border border-dashed bg-card p-5">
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
        {dues ? (
          <section aria-labelledby="dues-card" className="rounded-panel border bg-card p-5">
            <h2 id="dues-card" className="font-medium">
              Dues
            </h2>
            <p className="mt-1 font-heading text-2xl font-semibold tabular-nums">
              {formatPaise(dues.duesPaise)}
            </p>
            {dues.duesPaise > 0 ? (
              <Link href="/portal/payments" className={linkClass}>
                Pay now
              </Link>
            ) : (
              <p className="text-sm text-muted-foreground">You&apos;re all paid up.</p>
            )}
          </section>
        ) : null}
        {complaints.open > 0 || (!former && stay) ? (
          <section
            aria-labelledby="complaints-card"
            className="flex gap-4 rounded-panel border bg-card p-5"
          >
            <MessageSquareWarning
              aria-hidden="true"
              className="mt-0.5 size-6 shrink-0 text-primary"
            />
            <div className="min-w-0">
              <h2 id="complaints-card" className="font-medium">
                {complaints.open === 0
                  ? "No open complaints"
                  : `${complaints.open} open ${complaints.open === 1 ? "complaint" : "complaints"}`}
              </h2>
              {complaints.newest ? (
                <p className="mt-1 text-sm break-words text-muted-foreground">
                  Latest: {complaints.newest.title} (
                  {
                    TICKET_STATUS_LABELS[
                      complaints.newest.status as keyof typeof TICKET_STATUS_LABELS
                    ]
                  }
                  )
                </p>
              ) : null}
              <div className="flex flex-wrap gap-x-4">
                {complaints.newest ? (
                  <Link href="/portal/complaints" className={linkClass}>
                    Complaints
                  </Link>
                ) : null}
                {former ? null : (
                  <Link href="/portal/complaints/new" className={linkClass}>
                    Report a problem
                  </Link>
                )}
              </div>
            </div>
          </section>
        ) : null}
        {announcements.length > 0 ? (
          <section aria-labelledby="announcements-card">
            <h2
              id="announcements-card"
              className="flex items-center gap-2 font-heading text-xl font-semibold"
            >
              <Megaphone aria-hidden="true" className="size-5 text-primary" />
              Announcements
            </h2>
            <ul className="mt-3 flex flex-col gap-3">
              {announcements.map((item) => (
                <li key={item.id}>
                  <Link
                    href={`/portal/inbox/${item.id}`}
                    className="flex min-h-11 flex-col gap-1 rounded-panel border bg-card p-4 hover:bg-muted/50"
                  >
                    <span className={item.read ? "break-words" : "font-semibold break-words"}>
                      {item.urgent ? "Urgent: " : ""}
                      {item.title}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {formatInstant(item.createdAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link href="/portal/inbox?filter=announcements" className={linkClass}>
              All announcements
            </Link>
          </section>
        ) : null}
        <section aria-labelledby="quick-links">
          <h2 id="quick-links" className="sr-only">
            Quick links
          </h2>
          <ul className="grid gap-3 sm:grid-cols-3">
            {[
              { href: "/portal/room", label: "My room", icon: BedDouble },
              { href: "/portal/documents", label: "Documents", icon: FileText },
              { href: "/portal/contacts", label: "Contact the office", icon: Phone },
            ].map(({ href, label, icon: Icon }) => (
              <li key={href}>
                <Link
                  href={href}
                  className={buttonVariants({
                    variant: "outline",
                    className: "min-h-11 w-full justify-start gap-2",
                  })}
                >
                  <Icon aria-hidden="true" className="size-4" />
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
