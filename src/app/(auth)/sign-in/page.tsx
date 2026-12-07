import type { Metadata } from "next";
import { DemoSignIn } from "@/components/auth/demo-sign-in";
import { SignInForm } from "@/components/auth/sign-in-form";
import { safeNextPath } from "@/lib/next-path";
import { DEMO_ROLES, demoModeEnabled } from "@/server/identity";
import { rememberPendingVerificationAction } from "../pending-email-actions";
import { AuthHeading } from "@/components/auth/auth-heading";

/**
 * `next` can carry an invitation link (`/sign-in?next=/invite/<token>`): no referrer leaves
 * this page with it, and search engines must not index it (TD22, as `/invite/[token]`).
 */
export const metadata: Metadata = {
  title: "Sign in",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const NOTICES: Record<string, string> = {
  reset:
    "Your password has been changed and every device was signed out. Sign in with your new password.",
  "signed-out": "You have been signed out.",
};

/**
 * Sign-in (AC4). `next` is honoured only when it is a path on this site. With DEMO_MODE=true it
 * also offers one-click demo accounts (AC18). Rendered per request (it reads search params), so
 * DEMO_MODE is read at run time, not at build.
 */
export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : null);
  const notice = typeof params.notice === "string" ? (NOTICES[params.notice] ?? null) : null;
  return (
    <>
      <AuthHeading title="Sign in">Welcome back. Sign in to your organisation.</AuthHeading>
      <div className="mt-8">
        <SignInForm
          next={next}
          notice={notice}
          rememberUnverified={rememberPendingVerificationAction}
        />
      </div>
      {demoModeEnabled() ? (
        <div className="mt-10 border-t pt-8">
          <DemoSignIn roles={DEMO_ROLES} />
        </div>
      ) : null}
    </>
  );
}
