import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { otpValidMinutes } from "@/server/identity";
import { rememberPendingResetAction } from "../pending-email-actions";
import { AuthHeading } from "@/components/auth/auth-heading";

export const metadata: Metadata = { title: "Reset your password" };

/** Step 1 of a password reset by email code (AC5). */
export default function ForgotPasswordPage() {
  return (
    <>
      <AuthHeading title="Reset your password">
        If an account uses this email, we will send it a 6-digit code, valid for {otpValidMinutes()}{" "}
        minutes.
      </AuthHeading>
      <div className="mt-8">
        <ForgotPasswordForm rememberEmail={rememberPendingResetAction} />
      </div>
    </>
  );
}
