import type { Metadata } from "next";
import Link from "next/link";
import { OnboardingWizard } from "@/components/residents/onboarding-wizard";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { getOwnResident, ownResidentId, uploadLimitBytes } from "@/server/residents";
import {
  confirmOwnUploadAction,
  requestOwnUploadAction,
  saveOnboardingStepAction,
} from "./actions";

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
  let resident;
  try {
    resident = await getOwnResident(ctx, { residentId: await ownResidentId(ctx) });
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") {
      return (
        <>
          <h1 className="font-heading text-3xl font-semibold tracking-tight">Registration</h1>
          <p className="mt-3 text-muted-foreground">
            {ctx.orgName} hasn&apos;t set up your profile yet. Ask the warden to send you an
            invitation.
          </p>
        </>
      );
    }
    throw error;
  }

  if (resident.onboardingStatus === "submitted") {
    return (
      <>
        <h1 className="font-heading text-3xl font-semibold tracking-tight">Thank you</h1>
        <p className="mt-3 text-muted-foreground">
          Your registration is with {ctx.orgName}. They will verify your documents; you will see the
          result on your profile.
        </p>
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
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Finish registration</h1>
      <p className="mt-2 mb-6 text-muted-foreground">
        Your progress is saved at each step, so you can stop and come back to this page.
      </p>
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
