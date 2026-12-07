import type { Metadata } from "next";
import { Bell, BedDouble, FileText, Phone, ShieldCheck, DoorOpen } from "lucide-react";
import Link from "next/link";
import { ThemeSwitch } from "@/components/theme/theme-switch";
import { OwnProfileForm } from "@/components/residents/own-profile-form";
import { ONBOARDING_LABELS, VERIFICATION_LABELS } from "@/lib/residents";
import { AppError } from "@/server/errors";
import { getPageUser, getPortalCtx } from "@/server/identity";
import { getOwnResident, ownResidentId } from "@/server/residents";
import { updateOwnProfileAction } from "../onboarding/actions";
import { PageHeader } from "@/components/layout/page-header";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Profile" };
}

/** The resident's profile: who is signed in, account security, theme and sign-out. */
export default async function PortalProfilePage() {
  const ctx = await getPortalCtx();
  const user = await getPageUser();
  // The resident's own record, when an invitation has linked one (F4.3).
  // Both lookups are inside the chain: a member with the resident role and no resident record
  // yet (invited from Staff) has neither, and still gets the page.
  const resident = await ownResidentId(ctx)
    .then((residentId) => getOwnResident(ctx, { residentId }))
    .catch((error: unknown) => {
      if (error instanceof AppError && error.code === "NOT_FOUND") return null;
      throw error;
    });
  return (
    <>
      <PageHeader title="Profile" />
      <dl className="mt-6 rounded-panel border bg-card p-5">
        <dt className="text-sm text-muted-foreground">Name</dt>
        <dd className="font-medium break-words">{user.name}</dd>
        <dt className="mt-3 text-sm text-muted-foreground">Email</dt>
        <dd className="font-medium break-words">{user.email}</dd>
      </dl>
      {resident ? (
        <section aria-labelledby="my-details" className="mt-8">
          <h2 id="my-details" className="font-semibold">
            My details
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Registration: {ONBOARDING_LABELS[resident.onboardingStatus]}. Verification:{" "}
            {VERIFICATION_LABELS[resident.verificationStatus]}
            {resident.verificationStatus === "rejected" && resident.verificationReason
              ? ` (${resident.verificationReason})`
              : ""}
          </p>
          {ctx.portalAccess === "former" ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Your details can&apos;t be changed after checkout. Ask the office if something is
              wrong.
            </p>
          ) : (
            <>
              <OwnProfileForm
                residentId={resident.id}
                initial={{
                  phone: resident.phone,
                  emergencyName: resident.emergencyName ?? "",
                  emergencyPhone: resident.emergencyPhone ?? "",
                  emergencyRelation: resident.emergencyRelation ?? "",
                }}
                submit={updateOwnProfileAction}
              />
              <p className="mt-3 text-sm text-muted-foreground">
                To change your email, ask the warden.
              </p>
            </>
          )}
        </section>
      ) : null}
      <ul className="mt-6 flex flex-col gap-3">
        <li>
          <Link
            href="/portal/room"
            className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card px-4 hover:bg-muted"
          >
            <BedDouble aria-hidden="true" className="size-5 text-primary" />
            My room
          </Link>
        </li>
        <li>
          <Link
            href="/portal/documents"
            className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card px-4 hover:bg-muted"
          >
            <FileText aria-hidden="true" className="size-5 text-primary" />
            Documents
          </Link>
        </li>
        <li>
          <Link
            href="/portal/contacts"
            className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card px-4 hover:bg-muted"
          >
            <Phone aria-hidden="true" className="size-5 text-primary" />
            Contact the office
          </Link>
        </li>
        <li>
          <Link
            href="/portal/checkout"
            className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card px-4 hover:bg-muted"
          >
            <DoorOpen aria-hidden="true" className="size-5 text-primary" />
            Moving out
          </Link>
        </li>
        <li>
          <Link
            href="/account/security"
            className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card px-4 hover:bg-muted"
          >
            <ShieldCheck aria-hidden="true" className="size-5 text-primary" />
            Account security
          </Link>
        </li>
        <li>
          <Link
            href="/portal/inbox/preferences"
            className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card px-4 hover:bg-muted"
          >
            <Bell aria-hidden="true" className="size-5 text-primary" />
            Notification preferences
          </Link>
        </li>
      </ul>
      <section aria-labelledby="appearance" className="mt-8">
        <h2 id="appearance" className="font-semibold">
          Appearance
        </h2>
        <ThemeSwitch className="mt-2 w-fit" />
      </section>
    </>
  );
}
