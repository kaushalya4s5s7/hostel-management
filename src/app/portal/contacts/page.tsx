import type { Metadata } from "next";
import { Phone } from "lucide-react";
import Link from "next/link";
import { ContactsCard } from "@/components/portal/contacts-card";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { ownPropertyContacts, ownResidentId } from "@/server/residents";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Contact the office" };
}

/**
 * Contact the office (F15.1 support contacts, [added] A142): the contacts of the resident's
 * property, with the emergency phone first. A property without contacts says to ask at the front
 * desk; a resident without any property is told the contacts come with their bed.
 */
export default async function PortalContactsPage() {
  const ctx = await getPortalCtx();
  const contacts = await ownResidentId(ctx)
    .then((residentId) => ownPropertyContacts(ctx, { residentId }))
    .catch((error: unknown) => {
      if (error instanceof AppError && error.code === "NOT_FOUND") return null;
      throw error;
    });
  return (
    <>
      <PageHeader title="Contact the office" />
      <div className="mt-6 flex flex-col gap-6">
        {contacts ? (
          <ContactsCard {...contacts} />
        ) : (
          <EmptyState icon={<Phone />} title="No contacts yet">
            Your hostel&apos;s contacts will appear here once you have a bed.
          </EmptyState>
        )}
        {ctx.portalAccess === "former" ? null : (
          <Link
            href="/portal/complaints/new"
            className={buttonVariants({ className: "min-h-11 self-start" })}
          >
            Report a problem
          </Link>
        )}
      </div>
    </>
  );
}
