import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Button } from "@/components/ui/button";
import { signInPath } from "@/lib/next-path";
import { deviceLabel } from "@/lib/device";
import { currentSession, listUserSessions } from "@/server/identity";
import { endSessionAction } from "./actions";

export const metadata: Metadata = { title: "Account security" };

const PAGE = "/account/security";

const when = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});

/**
 * The signed-in user's active sessions (device, last seen), each of which can be ended, and
 * sign-out. Two-step sign-in setup joins this page in ticket 06; the app shell in ticket 05.
 */
export default async function AccountSecurityPage() {
  const current = await currentSession();
  if (!current) redirect(signInPath(PAGE));
  const sessions = await listUserSessions(current.user.id);

  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Account security</h1>
      <p className="mt-2 text-muted-foreground">Signed in as {current.user.email}.</p>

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
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-4"
              >
                <div className="flex flex-col gap-1">
                  <p className="font-medium">
                    {label}
                    {isCurrent ? (
                      <span className="ml-2 text-sm text-muted-foreground">(this device)</span>
                    ) : null}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Last active {when.format(session.lastSeenAt)} · signed in{" "}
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
