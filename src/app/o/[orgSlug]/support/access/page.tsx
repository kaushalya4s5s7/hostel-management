import type { Metadata } from "next";
import { forbidden } from "next/navigation";
import { GrantAccessForm, RevokeAccessButton } from "@/components/support/support-forms";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listActiveGrants, supportAccessMaxHours } from "@/server/support";
import { grantSupportAccessAction, revokeSupportAccessAction } from "../actions";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Support access" };

const date = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/**
 * Support access (F17.3, `org.owner`): let a platform operator read this organisation for a
 * limited time. Read-only, never identity documents, revocable at any time, audited.
 */
export default async function SupportAccessPage({
  params,
}: PageProps<"/o/[orgSlug]/support/access">) {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "org.owner")) forbidden();
  const grants = await listActiveGrants(ctx);
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Support access"
        subtitle={
          <>
            Give a member of the platform team read-only access to {ctx.orgName} for a limited time.
            They can view pages but change nothing and never see identity documents. You can revoke
            it at any time, and every visit is recorded in Activity.
          </>
        }
      />

      <section aria-labelledby="active-heading" className="mt-8">
        <h2 id="active-heading" className="font-heading text-xl font-semibold">
          Active access
        </h2>
        {grants.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No one has access right now.</p>
        ) : (
          <ul className="mt-3 divide-y rounded-panel border">
            {grants.map((grant) => (
              <li
                key={grant.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <span>
                  <span className="font-medium">{grant.operatorEmail}</span>
                  <br />
                  <span className="text-sm text-muted-foreground">
                    Until {date.format(grant.expiresAt)}. {grant.reason}
                  </span>
                </span>
                <RevokeAccessButton
                  orgSlug={ctx.orgSlug}
                  grantId={grant.id}
                  label={grant.operatorEmail}
                  submit={revokeSupportAccessAction}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="grant-heading" className="mt-10">
        <h2 id="grant-heading" className="font-heading text-xl font-semibold">
          Grant access
        </h2>
        <div className="mt-4">
          <GrantAccessForm
            orgSlug={ctx.orgSlug}
            maxHours={supportAccessMaxHours()}
            submit={grantSupportAccessAction}
          />
        </div>
      </section>
    </div>
  );
}
