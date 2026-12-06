import type { Metadata } from "next";
import { SignInForm } from "@/components/auth/sign-in-form";
import { safeNextPath } from "@/lib/next-path";
import { rememberPendingVerificationAction } from "../pending-email-actions";

export const metadata: Metadata = { title: "Sign in" };

const NOTICES: Record<string, string> = {
  reset:
    "Your password has been changed and every device was signed out. Sign in with your new password.",
  "signed-out": "You have been signed out.",
};

/** Sign-in (AC4). `next` is honoured only when it is a path on this site. */
export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : null);
  const notice = typeof params.notice === "string" ? (NOTICES[params.notice] ?? null) : null;
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Sign in</h1>
      <div className="mt-8">
        <SignInForm
          next={next}
          notice={notice}
          rememberUnverified={rememberPendingVerificationAction}
        />
      </div>
    </>
  );
}
