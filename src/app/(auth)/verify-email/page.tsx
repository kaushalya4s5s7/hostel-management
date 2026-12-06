import type { Metadata } from "next";
import { connection } from "next/server";
import { VerifyEmailForm } from "@/components/auth/verify-email-form";
import { otpValidMinutes, pendingVerificationEmail } from "@/server/identity";

export const metadata: Metadata = { title: "Verify your email" };

/** The only page an unverified account can use (ADR-021, AC3). */
export default async function VerifyEmailPage() {
  await connection();
  const email = await pendingVerificationEmail();
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Verify your email</h1>
      <p className="mt-2 text-muted-foreground">
        {email
          ? "We sent a 6-digit code to the email address below. Enter it to finish setting up your account."
          : "Enter your email address and the 6-digit code we sent you."}
      </p>
      <div className="mt-8">
        <VerifyEmailForm defaultEmail={email ?? ""} validMinutes={otpValidMinutes()} />
      </div>
    </>
  );
}
