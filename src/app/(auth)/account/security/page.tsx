import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { DisableMfaForm } from "@/components/auth/disable-mfa-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Badge } from "@/components/ui/badge";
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

      <section
        aria-labelledby="mfa-heading"
        className="mt-8 flex flex-col gap-3 rounded-panel border border-border bg-background p-4"
      >
        <h2
          id="mfa-heading"
          className="flex items-center justify-between gap-3 font-heading text-xl font-semibold"
        >
          Two-step sign-in
          <Badge variant={mfa.enabled ? "default" : "outline"}>{mfa.enabled ? "On" : "Off"}</Badge>
        </h2>
        {mfa.enabled ? (
          <>
            <p>Signing in asks for a code from your authenticator app or a backup code.</p>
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
            This is a shared demo account, so two-step sign-in and the password can&apos;t be
            changed here.
          </p>
        ) : (
          <>
            <p>Signing in asks only for your password.</p>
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
        {/* One bordered list, one row a session: the device and its dates on the left, the
            button on the right at one position in every row. */}
        <ul className="divide-y divide-border overflow-hidden rounded-panel border border-border bg-background">
          {sessions.map((session) => {
            const isCurrent = session.id === current.session.id;
            const label = deviceLabel(session.userAgent);
            return (
              <li
                key={session.id}
                className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {label}
                    {isCurrent ? <Badge variant="secondary">This device</Badge> : null}
                  </p>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
                    <dt>Last active</dt>
                    <dd className="whitespace-nowrap tabular-nums">
                      {when.format(session.lastSeenAt)}
                    </dd>
                    <dt>Signed in</dt>
                    <dd className="whitespace-nowrap tabular-nums">
                      {when.format(session.createdAt)}
                    </dd>
                  </dl>
                </div>
                <form action={endSessionAction} className="shrink-0">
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
