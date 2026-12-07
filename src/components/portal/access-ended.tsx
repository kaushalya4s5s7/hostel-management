import { ContactsCard, type ContactsCardProps } from "@/components/portal/contacts-card";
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
  property: ContactsCardProps | null;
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
        <div className="mt-6">
          <ContactsCard {...property} />
        </div>
      ) : null}
      <SignOutButton className="mt-8" />
    </>
  );
}
