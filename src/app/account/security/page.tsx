import type { Metadata } from "next";
import Link from "next/link";
import { ThemeSwitch } from "@/components/theme/theme-switch";
import { getPageMember } from "@/server/identity";

export const metadata: Metadata = { title: "Account security" };

/**
 * Placeholder so "Account security" in the sidebar and the portal works (ticket 05). Ticket 03
 * (sessions) and ticket 06 (two-factor sign-in) replace it. Any signed-in, verified user.
 */
export default async function AccountSecurityPage() {
  await getPageMember();
  return (
    <>
      <header className="border-b">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4 px-4 py-2 sm:px-6">
          <Link
            href="/orgs"
            className="flex min-h-11 items-center font-heading text-lg font-semibold tracking-tight"
          >
            Hostel Management
          </Link>
          <ThemeSwitch />
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 outline-none sm:px-6"
      >
        <h1 className="font-heading text-3xl font-semibold tracking-tight">Account security</h1>
        <p className="mt-2 text-muted-foreground">
          Your password, two-step sign-in and the devices you are signed in on will be managed here.
          These settings are not available yet.
        </p>
        <Link
          href="/orgs"
          className="mt-6 inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          Back to your organisation
        </Link>
      </main>
    </>
  );
}
