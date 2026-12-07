import type { Metadata } from "next";
import Link from "next/link";
import { OrgActions } from "@/components/platform/org-actions";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { authorizePlatform, getPlatformPageCtx } from "@/server/identity";
import { listOrganisations } from "@/server/platform";
import { listPlans, type EffectiveStatus } from "@/server/subscriptions";
import {
  changePlanAction,
  extendTrialAction,
  recordRenewalAction,
  setSubscriptionStatusAction,
} from "./actions";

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
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Organisations</h1>
      <p className="mt-2 text-muted-foreground">{list.total} in total.</p>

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
          className="h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
        />
        <button
          type="submit"
          className="h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground"
        >
          Search
        </button>
      </form>

      {list.rows.length === 0 ? (
        <p className="mt-8 text-muted-foreground">No organisation matches.</p>
      ) : (
        <div className="mt-8 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-muted-foreground">
              <tr>
                <th className="py-2 pr-4 font-medium">Organisation</th>
                <th className="py-2 pr-4 font-medium">Plan</th>
                <th className="py-2 pr-4 font-medium">Status</th>
                <th className="py-2 pr-4 font-medium">Usage</th>
                <th className="py-2 pr-4 font-medium">Dates</th>
                <th className="py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => (
                <tr key={row.orgId} className="border-b align-top">
                  <td className="py-3 pr-4">
                    <span className="font-medium">{row.name}</span>
                    <br />
                    <span className="text-muted-foreground">{row.slug}</span>
                  </td>
                  <td className="py-3 pr-4">{row.plan?.name ?? "None"}</td>
                  <td className="py-3 pr-4">
                    {row.status ? (
                      <Badge variant="secondary">{STATUS_LABELS[row.status.status]}</Badge>
                    ) : (
                      "No subscription"
                    )}
                  </td>
                  <td className="py-3 pr-4">
                    {row.usage && row.plan
                      ? `${row.usage.beds} of ${row.plan.maxBeds} beds, ${row.usage.properties} of ${row.plan.maxProperties} properties`
                      : "-"}
                  </td>
                  <td className="py-3 pr-4">
                    {row.trialEndsAt ? <div>Trial ends {date.format(row.trialEndsAt)}</div> : null}
                    {row.currentPeriodEnd ? (
                      <div>Period ends {date.format(row.currentPeriodEnd)}</div>
                    ) : null}
                    {row.status?.readOnlyFrom && row.status.status !== "read_only" ? (
                      <div>Read-only from {date.format(row.status.readOnlyFrom)}</div>
                    ) : null}
                  </td>
                  <td className="py-3">
                    <OrgActions
                      orgId={row.orgId}
                      orgName={row.name}
                      currentPlanCode={row.plan?.code ?? ""}
                      plans={plans.map((plan) => ({ code: plan.code, name: plan.name }))}
                      changePlan={changePlanAction}
                      extendTrial={extendTrialAction}
                      recordRenewal={recordRenewalAction}
                      setStatus={setSubscriptionStatusAction}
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
