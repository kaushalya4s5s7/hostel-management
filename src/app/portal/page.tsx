import type { Metadata } from "next";
import { House } from "lucide-react";
import Link from "next/link";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import { getOwnResident, ownResidentId } from "@/server/residents";
import { PageHeader } from "@/components/layout/page-header";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Home" };
}

/**
 * The resident portal's home. A placeholder until resident onboarding (feature 3) gives the
 * resident a stay: then their room, dues and requests appear here.
 */
export default async function PortalHomePage() {
  const ctx = await getPortalCtx();
  const resident = await getOwnResident(ctx, { residentId: await ownResidentId(ctx) }).catch(
    (error: unknown) => {
      if (error instanceof AppError && error.code === "NOT_FOUND") return null;
      throw error;
    },
  );
  return (
    <>
      <PageHeader title="Home" />
      {resident && resident.onboardingStatus !== "submitted" ? (
        <div className="mt-6 rounded-panel border bg-card p-5">
          <p className="font-medium">Finish your registration</p>
          <p className="mt-1 text-sm text-muted-foreground">
            It takes a few minutes, and your progress is saved.
          </p>
          <Link
            href="/portal/onboarding"
            className="mt-3 inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
          >
            {resident.stepsDone > 0 ? "Continue" : "Start"}
          </Link>
        </div>
      ) : null}
      <div className="mt-6 flex gap-4 rounded-panel border border-dashed bg-card p-5">
        <House aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-primary" />
        <div>
          <p className="font-medium">Your hostel will appear here.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Once {ctx.orgName} adds you to a bed, you will see your room, your dues and your
            requests on this page.
          </p>
        </div>
      </div>
    </>
  );
}
