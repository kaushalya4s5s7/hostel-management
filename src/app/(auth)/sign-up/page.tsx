import type { Metadata } from "next";
import Link from "next/link";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { minimumPasswordLength, PASSWORD_MAX_LENGTH } from "@/server/identity";
import { signUpOwnerAction } from "./actions";
import { AuthHeading } from "@/components/auth/auth-heading";

const POLICY_LINK =
  "inline-flex min-h-6 items-center font-medium text-foreground underline underline-offset-4";

export const metadata: Metadata = { title: "Create your account" };

/** Owner sign-up (F1.4, ADR-021): a new organisation with you as its owner. */
export default function SignUpPage() {
  return (
    <>
      <AuthHeading title="Create your account">
        For hostel and PG owners. Staff join by invitation from their owner.
      </AuthHeading>
      <div className="mt-8">
        <SignUpForm
          submit={signUpOwnerAction}
          // Owners must turn on two-step sign-in, so 8 characters are enough (ADR-004).
          minPasswordLength={minimumPasswordLength(true)}
          maxPasswordLength={PASSWORD_MAX_LENGTH}
        />
      </div>
      <p className="mt-6 text-sm text-muted-foreground">
        By creating an account you agree to the{" "}
        <Link href="/terms" className={POLICY_LINK}>
          Terms of use
        </Link>{" "}
        and the{" "}
        <Link href="/privacy" className={POLICY_LINK}>
          Privacy policy
        </Link>
        .
      </p>
    </>
  );
}
