import type { Metadata } from "next";
import { connection } from "next/server";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import {
  minimumPasswordLength,
  otpValidMinutes,
  PASSWORD_MAX_LENGTH,
  pendingResetEmail,
} from "@/server/identity";
import { AuthHeading } from "@/components/auth/auth-heading";

export const metadata: Metadata = { title: "Choose a new password" };

/** Step 2 of a password reset by email code (AC5). */
export default async function ResetPasswordPage() {
  await connection();
  const email = await pendingResetEmail();
  return (
    <>
      <AuthHeading title="Choose a new password">
        Enter the 6-digit code from the email and a new password. Every device signed in to your
        account will be signed out.
      </AuthHeading>
      <div className="mt-8">
        <ResetPasswordForm
          defaultEmail={email ?? ""}
          validMinutes={otpValidMinutes()}
          // The server applies the account's own minimum (8 with two-step sign-in, ADR-004).
          minPasswordLength={minimumPasswordLength(false)}
          maxPasswordLength={PASSWORD_MAX_LENGTH}
        />
      </div>
    </>
  );
}
