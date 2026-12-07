import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { DisableMfaForm } from "@/components/auth/disable-mfa-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Button } from "@/components/ui/button";
import { signInPath } from "@/lib/next-path";
import { deviceLabel } from "@/lib/device";
import {
  accountSessionScope,
  currentSession,
  listUserSessions,
  userMfaStatus,
} from "@/server/identity";
import { endSessionAction } from "./actions";
import { AuthHeading, AuthPlain } from "@/components/auth/auth-heading";

export const metadata: Metadata = { title: "Account security" };

const PAGE = "/account/security";

const when = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});

/**
 * Two-step sign-in (on/off, set up, turn off when the role allows it: AC6), the signed-in
 * user's active sessions (device, last seen), each of which can be ended, and sign-out. The
 * app shell joins this page in ticket 05.
 */
export default async function AccountSecurityPage() {
  const current = await currentSession();
  if (!current) redirect(signInPath(PAGE));
  // A shared demo account shows only this visitor's session (ADR-021).
  const only = await accountSessionScope(current.user.id, current.session.id);
  const demo = only !== undefined;
  const [sessions, mfa] = await Promise.all([
    listUserSessions(current.user.id, {}, only),
    userMfaStatus(current.user.id),
  ]);

  return (
    <>
      <AuthPlain />
      <AuthHeading title="Account security">Signed in as {current.user.email}.</AuthHeading>

      <section aria-labelledby="mfa-heading" className="mt-8 flex flex-col gap-4">
        <h2 id="mfa-heading" className="font-heading text-xl font-semibold">
          Two-step sign-in
        </h2>
        {mfa.enabled ? (
          <>
            <p>On: signing in asks for a code from your authenticator app or a backup code.</p>
            {mfa.required ? (
              <p className="text-sm text-muted-foreground">
                Your role requires two-step sign-in, so it can&apos;t be turned off.
              </p>
            ) : (
              <DisableMfaForm />
            )}
          </>
        ) : demo ? (
          <p>
            Off. This is a shared demo account, so two-step sign-in and the password can&apos;t be
            changed here.
          </p>
        ) : (
          <>
            <p>Off: signing in asks only for your password.</p>
            <Link
              href={`/account/security/setup?next=${encodeURIComponent(PAGE)}`}
              className="text-primary underline underline-offset-4"
            >
              Set up two-step sign-in
            </Link>
          </>
        )}
      </section>

      <section aria-labelledby="sessions-heading" className="mt-8 flex flex-col gap-4">
        <h2 id="sessions-heading" className="font-heading text-xl font-semibold">
          Where you are signed in
        </h2>
        <ul className="flex flex-col gap-3">
          {sessions.map((session) => {
            const isCurrent = session.id === current.session.id;
            const label = deviceLabel(session.userAgent);
            return (
              <li
                key={session.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-panel border bg-card p-4"
              >
                <div className="flex flex-col gap-1">
                  <p className="font-medium">
                    {label}
                    {isCurrent ? (
                      <span className="ml-2 text-sm text-muted-foreground">(this device)</span>
                    ) : null}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Last active {when.format(session.lastSeenAt)}, signed in{" "}
                    {when.format(session.createdAt)}
                  </p>
                </div>
                <form action={endSessionAction}>
                  <input type="hidden" name="sessionId" value={session.id} />
                  <Button
                    type="submit"
                    variant="outline"
                    aria-label={`End session: ${label}${isCurrent ? " (this device)" : ""}, last active ${when.format(session.lastSeenAt)}`}
                  >
                    End session
                  </Button>
                </form>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="mt-8">
        <SignOutButton />
      </div>
    </>
  );
}
