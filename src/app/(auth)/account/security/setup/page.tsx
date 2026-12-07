import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { MfaSetup } from "@/components/auth/mfa-setup";
import { safeNextPath, signInPath } from "@/lib/next-path";
import { currentSession, userIsDemoAccount, userMfaStatus } from "@/server/identity";
import { totpSetupAction } from "./actions";
import { AuthHeading, AuthPlain } from "@/components/auth/auth-heading";

export const metadata: Metadata = { title: "Set up two-step sign-in" };

const PAGE = "/account/security/setup";

/**
 * TOTP enrolment (AC6): password, then a QR code and manual key, then a code from the
 * authenticator confirms it, then the 10 backup codes are shown once. Owners and admins are
 * sent here by getCtx until they finish; afterwards they continue to `next`.
 */
export default async function MfaSetupPage({ searchParams }: PageProps<"/account/security/setup">) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : null);
  const current = await currentSession();
  if (!current) redirect(signInPath(next ? `${PAGE}?next=${encodeURIComponent(next)}` : PAGE));
  if (!current.user.emailVerified) redirect("/verify-email");
  const [{ enabled, required }, demo] = await Promise.all([
    userMfaStatus(current.user.id),
    userIsDemoAccount(current.user.id),
  ]);
  const destination = next ?? "/orgs";

  return (
    <>
      <AuthPlain />
      <AuthHeading title="Set up two-step sign-in" />
      {demo && !enabled ? (
        // KD9: enrolling would lock every other visitor out of the shared account.
        <div className="mt-6 flex flex-col gap-4">
          <p>
            This is a shared demo account, so two-step sign-in can&apos;t be set up on it. Sign up
            for your own organisation to try it.
          </p>
          <Link href={destination} className="text-primary underline underline-offset-4">
            Continue
          </Link>
        </div>
      ) : enabled ? (
        <div className="mt-6 flex flex-col gap-4">
          <p>Two-step sign-in is on for your account.</p>
          <Link href={destination} className="text-primary underline underline-offset-4">
            Continue
          </Link>
        </div>
      ) : (
        <>
          <p className="mt-2 text-base text-muted-foreground">
            {required
              ? "Your role needs a second step when you sign in: a 6-digit code from an authenticator app on your phone. Set it up to continue."
              : "Add a second step to your sign-in: a 6-digit code from an authenticator app on your phone."}
          </p>
          <div className="mt-8">
            <MfaSetup next={destination} renderSetup={totpSetupAction} />
          </div>
        </>
      )}
    </>
  );
}
