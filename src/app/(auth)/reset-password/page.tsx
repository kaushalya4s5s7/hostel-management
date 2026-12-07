import type { Metadata } from "next";
import { connection } from "next/server";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import {
  minimumPasswordLength,
  otpValidMinutes,
  PASSWORD_MAX_LENGTH,
  pendingResetEmail,
} from "@/server/identity";

export const metadata: Metadata = { title: "Choose a new password" };

/** Step 2 of a password reset by email code (AC5). */
export default async function ResetPasswordPage() {
  await connection();
  const email = await pendingResetEmail();
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Choose a new password</h1>
      <p className="mt-2 text-muted-foreground">
        Enter the 6-digit code from the email and a new password. Every device signed in to your
        account will be signed out.
      </p>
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
