import type { Metadata } from "next";
import Link from "next/link";
import { OrgActions } from "@/components/platform/org-actions";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { systemClock } from "@/server/adapters/clock";
import { authorizePlatform, getPlatformPageCtx } from "@/server/identity";
import { listOrganisations } from "@/server/platform";
import { listPlans, type EffectiveStatus } from "@/server/subscriptions";
import {
  changePlanAction,
  extendTrialAction,
  purgeOrganisationAction,
  recordRenewalAction,
  setSubscriptionStatusAction,
} from "./actions";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";

export const metadata: Metadata = { title: "Organisations" };

const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: DEFAULT_TIME_ZONE });
const STATUS_LABELS: Record<EffectiveStatus, string> = {
  trialing: "Trial",
  active: "Active",
  grace: "Grace period",
  read_only: "Read-only",
  closed: "Closed",
};

/**
 * Organisations with plan, effective status, usage and dates (F17.1; `platform.manage`):
 * searchable by name or slug, paged. Each row opens the four platform actions.
 */
export default async function PlatformPage({ searchParams }: PageProps<"/platform">) {
  const ctx = await getPlatformPageCtx();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q : undefined;
  const pageParam = typeof params.page === "string" ? Number(params.page) : 1;
  const page = Number.isInteger(pageParam) && pageParam >= 1 ? pageParam : 1;
  authorizePlatform(ctx, "platform.manage");
  const [list, plans] = await Promise.all([listOrganisations(ctx, { q, page }), listPlans()]);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (target: number) =>
    `/platform?${new URLSearchParams({ ...(q ? { q } : {}), page: String(target) })}`;

  return (
    <div>
      <PageHeader title="Organisations" subtitle={<>{list.total} in total.</>} />

      <form action="/platform" method="get" role="search" className="mt-6 flex max-w-md gap-2">
        <label htmlFor="platform-q" className="sr-only">
          Search by name or slug
        </label>
        <input
          id="platform-q"
          name="q"
          defaultValue={q ?? ""}
          maxLength={100}
          placeholder="Search by name or slug"
          className="h-11 w-full rounded-xl border border-input bg-card px-3.5 text-sm"
        />
        <button
          type="submit"
          className="h-11 rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
        >
          Search
        </button>
      </form>

      {list.rows.length === 0 ? (
        <p className="mt-8 text-muted-foreground">No organisation matches.</p>
      ) : (
        <div className={cn(tableClasses.panel, "mt-8")}>
          <table className={tableClasses.table}>
            <thead className={tableClasses.head}>
              <tr>
                <th scope="col" className={tableClasses.th}>
                  Organisation
                </th>
                <th scope="col" className={tableClasses.th}>
                  Plan
                </th>
                <th scope="col" className={tableClasses.th}>
                  Status
                </th>
                <th scope="col" className={tableClasses.th}>
                  Usage
                </th>
                <th scope="col" className={tableClasses.th}>
                  Dates
                </th>
                <th scope="col" className={tableClasses.th}>
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.orgId} className={tableClasses.row}>
                  <td className={tableClasses.cell}>
                    <span className="font-medium">{row.name}</span>
                    <br />
                    <span className="text-muted-foreground">{row.slug}</span>
                  </td>
                  <td className={tableClasses.cell}>{row.plan?.name ?? "None"}</td>
                  <td className={tableClasses.cell}>
                    {row.status ? (
                      <Badge variant="secondary">{STATUS_LABELS[row.status.status]}</Badge>
                    ) : (
                      "No subscription"
                    )}
                  </td>
                  <td className={tableClasses.cell}>
                    {row.usage && row.plan
                      ? `${row.usage.beds} of ${row.plan.maxBeds} beds, ${row.usage.properties} of ${row.plan.maxProperties} properties`
                      : "-"}
                  </td>
                  <td className={tableClasses.cell}>
                    {row.trialEndsAt ? <div>Trial ends {date.format(row.trialEndsAt)}</div> : null}
                    {row.currentPeriodEnd ? (
                      <div>Period ends {date.format(row.currentPeriodEnd)}</div>
                    ) : null}
                    {row.status?.readOnlyFrom && row.status.status !== "read_only" ? (
                      <div>Read-only from {date.format(row.status.readOnlyFrom)}</div>
                    ) : null}
                    {row.purgedAt ? (
                      <div>Deleted on {date.format(row.purgedAt)}</div>
                    ) : row.closedAt && row.purgeAfter ? (
                      <div>
                        Closed {date.format(row.closedAt)}; data deleted from{" "}
                        {date.format(row.purgeAfter)}
                      </div>
                    ) : null}
                  </td>
                  <td className={tableClasses.cell}>
                    <OrgActions
                      orgId={row.orgId}
                      orgName={row.name}
                      currentPlanCode={row.plan?.code ?? ""}
                      plans={plans.map((plan) => ({ code: plan.code, name: plan.name }))}
                      changePlan={changePlanAction}
                      extendTrial={extendTrialAction}
                      recordRenewal={recordRenewalAction}
                      setStatus={setSubscriptionStatusAction}
                      purge={
                        row.purgeAfter &&
                        !row.purgedAt &&
                        !row.isDemo &&
                        row.status?.status === "closed" &&
                        row.purgeAfter.getTime() <= systemClock.now().getTime()
                          ? { slug: row.slug, submit: purgeOrganisationAction }
                          : undefined
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 ? (
        <nav aria-label="Pages" className="mt-6 flex items-center gap-4 text-sm">
          {list.page > 1 ? (
            <Link
              href={link(list.page - 1)}
              className="inline-flex min-h-11 items-center underline"
            >
              Previous
            </Link>
          ) : null}
          <span>
            Page {list.page} of {pages}
          </span>
          {list.page < pages ? (
            <Link
              href={link(list.page + 1)}
              className="inline-flex min-h-11 items-center underline"
            >
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
