import type { Metadata } from "next";
import Link from "next/link";
import { AcceptInvitationForm } from "@/components/invitations/accept-invitation-form";
import { signInPath } from "@/lib/next-path";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { AppError } from "@/server/errors";
import {
  getSessionUser,
  PASSWORD_MAX_LENGTH,
  readInvitation,
  type InvitationPreview,
} from "@/server/identity";
import { acceptInvitationAction } from "./actions";
import { AuthHeading } from "@/components/auth/auth-heading";

/*
 * The token is in this page's URL: no referrer leaves it (even to this site's own pages), and
 * search engines must not index it.
 */
export const metadata: Metadata = {
  title: "Invitation",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const HEADINGS: Record<string, string> = {
  INVITE_INVALID: "This invitation link isn't valid",
  INVITE_EXPIRED: "This invitation has expired",
  INVITE_USED: "This invitation has already been used",
};

async function preview(
  token: string,
  viewer: string | null,
): Promise<InvitationPreview | AppError> {
  try {
    return await readInvitation(token, {}, viewer);
  } catch (error) {
    if (error instanceof AppError && error.code in HEADINGS) return error;
    throw error;
  }
}

/** `/invite/[token]` (spec "Staff", AC11): shows organisation and role, then accepts. */
export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const session = await getSessionUser();
  const invitation = await preview(token, session?.userId ?? null);

  if (invitation instanceof AppError) {
    return (
      <>
        <AuthHeading title={HEADINGS[invitation.code]}>{invitation.message}</AuthHeading>
        <p className="mt-6">
          <Link href="/sign-in" className="text-primary underline underline-offset-4">
            Go to sign in
          </Link>
        </p>
      </>
    );
  }

  const role = ORG_ROLE_LABELS[invitation.role];
  return (
    <>
      <AuthHeading title={`Join ${invitation.orgName}`}>
        You have been invited as <strong className="text-foreground">{role}</strong>. The invitation
        is for <strong className="text-foreground">{invitation.email}</strong>.
      </AuthHeading>
      <div className="mt-8">
        {invitation.viewer === "other" ? (
          <p
            role="alert"
            className="rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
          >
            You are signed in with a different email. Sign out, then open this link again and sign
            in as {invitation.email}.
          </p>
        ) : invitation.viewer === "invitee" ? (
          <AcceptInvitationForm
            token={token}
            newAccount={false}
            submit={acceptInvitationAction}
            minPasswordLength={invitation.minPasswordLength}
            maxPasswordLength={PASSWORD_MAX_LENGTH}
          />
        ) : invitation.accountExists ? (
          <>
            <p className="text-muted-foreground">
              You already have an account. Sign in as {invitation.email} to accept.
            </p>
            <p className="mt-6">
              <Link
                href={signInPath(`/invite/${token}`)}
                className="text-primary underline underline-offset-4"
              >
                Sign in to accept
              </Link>
            </p>
          </>
        ) : (
          <AcceptInvitationForm
            token={token}
            newAccount
            submit={acceptInvitationAction}
            minPasswordLength={invitation.minPasswordLength}
            maxPasswordLength={PASSWORD_MAX_LENGTH}
          />
        )}
      </div>
    </>
  );
}
