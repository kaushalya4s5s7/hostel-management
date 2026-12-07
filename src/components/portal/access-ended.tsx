import { SignOutButton } from "@/components/auth/sign-out-button";
import { PageHeader } from "@/components/layout/page-header";
import { formatDay } from "@/lib/stays";

/**
 * The page a resident sees once their access has ended (F15.2): when it ended, whom to ask, and
 * sign-out. Nothing else of the organisation is reachable.
 */
export function AccessEnded({
  orgName,
  endedOn,
  property,
}: {
  orgName: string;
  /** The first day without access, `YYYY-MM-DD`. */
  endedOn: string | null;
  property: { name: string; address: string } | null;
}) {
  return (
    <>
      <PageHeader
        title="Your access has ended"
        subtitle={
          endedOn
            ? `Your access to ${orgName} ended on ${formatDay(endedOn)}.`
            : `Your access to ${orgName} has ended.`
        }
      />
      {property ? (
        <section aria-labelledby="office" className="mt-6 rounded-panel border bg-card p-5">
          <h2 id="office" className="font-medium">
            Need something from the office?
          </h2>
          <p className="mt-1 text-sm break-words">{property.name}</p>
          <p className="text-sm break-words text-muted-foreground">{property.address}</p>
        </section>
      ) : null}
      <SignOutButton className="mt-8" />
    </>
  );
}
