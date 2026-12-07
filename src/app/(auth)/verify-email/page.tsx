import type { Metadata } from "next";
import { connection } from "next/server";
import { VerifyEmailForm } from "@/components/auth/verify-email-form";
import { otpValidMinutes, pendingVerificationEmail } from "@/server/identity";
import { AuthHeading } from "@/components/auth/auth-heading";

export const metadata: Metadata = { title: "Verify your email" };

/** The only page an unverified account can use (ADR-021, AC3). */
export default async function VerifyEmailPage() {
  await connection();
  const email = await pendingVerificationEmail();
  return (
    <>
      <AuthHeading title="Verify your email">
        {email
          ? "We sent a 6-digit code to the email address below. Enter it to finish setting up your account."
          : "Enter your email address and the 6-digit code we sent you."}
      </AuthHeading>
      <div className="mt-8">
        <VerifyEmailForm defaultEmail={email ?? ""} validMinutes={otpValidMinutes()} />
      </div>
    </>
  );
}
