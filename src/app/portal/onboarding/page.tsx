import type { Metadata } from "next";
import Link from "next/link";
import { OnboardingWizard } from "@/components/residents/onboarding-wizard";
import { AppError } from "@/server/errors";
import { notFound } from "next/navigation";
import { getPortalCtx } from "@/server/identity";
import { getOwnResident, ownResidentId, uploadLimitBytes } from "@/server/residents";
import {
  confirmOwnUploadAction,
  requestOwnUploadAction,
  saveOnboardingStepAction,
} from "./actions";
import { PageHeader } from "@/components/layout/page-header";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Registration" };
}

/**
 * The resident's three-step registration (F4.3). Opens at the first unfinished step with the
 * earlier answers, so closing the tab and returning to the invitation link resumes it. A
 * resident whose record isn't linked yet (no invitation accepted) sees an explanation.
 */
export default async function OnboardingPage() {
  const ctx = await getPortalCtx();
  // Registration is a write: a former resident doesn't get it (F15.2).
  if (ctx.portalAccess === "former") notFound();
  let resident;
  try {
    resident = await getOwnResident(ctx, { residentId: await ownResidentId(ctx) });
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") {
      return (
        <>
          <PageHeader
            title="Registration"
            subtitle={
              <>
                {ctx.orgName} hasn&apos;t set up your profile yet. Ask the warden to send you an
                invitation.
              </>
            }
          />
        </>
      );
    }
    throw error;
  }

  if (resident.onboardingStatus === "submitted") {
    return (
      <>
        <PageHeader
          title="Thank you"
          subtitle={
            <>
              Your registration is with {ctx.orgName}. They will verify your documents; you will see
              the result on your profile.
            </>
          }
        />
        <p className="mt-6">
          <Link
            href="/portal/profile"
            className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
          >
            View your profile
          </Link>
        </p>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Finish registration"
        subtitle="Your progress is saved at each step, so you can stop and come back to this page."
        className="mb-6"
      />
      <OnboardingWizard
        residentId={resident.id}
        startStep={resident.nextStep}
        initial={{
          phone: resident.phone,
          emergencyName: resident.emergencyName ?? "",
          emergencyPhone: resident.emergencyPhone ?? "",
          emergencyRelation: resident.emergencyRelation ?? "",
          idDocType: resident.idDocType,
          idNumber: "",
        }}
        uploaded={resident.uploaded}
        maxBytes={uploadLimitBytes()}
        actions={{
          save: saveOnboardingStepAction,
          request: requestOwnUploadAction,
          confirm: confirmOwnUploadAction,
        }}
      />
    </>
  );
}
