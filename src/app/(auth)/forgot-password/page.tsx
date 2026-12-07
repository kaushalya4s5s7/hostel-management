import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { otpValidMinutes } from "@/server/identity";
import { rememberPendingResetAction } from "../pending-email-actions";

export const metadata: Metadata = { title: "Reset your password" };

/** Step 1 of a password reset by email code (AC5). */
export default function ForgotPasswordPage() {
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Reset your password</h1>
      <p className="mt-2 text-muted-foreground">
        If an account uses this email, we will send it a 6-digit code, valid for {otpValidMinutes()}{" "}
        minutes.
      </p>
      <div className="mt-8">
        <ForgotPasswordForm rememberEmail={rememberPendingResetAction} />
      </div>
    </>
  );
}
