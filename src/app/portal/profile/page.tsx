import type { Metadata } from "next";
import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { SignOutButton } from "@/components/shell/sign-out-button";
import { ThemeSwitch } from "@/components/theme/theme-switch";
import { getPageUser, getPortalCtx } from "@/server/identity";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Profile" };
}

/** The resident's profile: who is signed in, account security, theme and sign-out. */
export default async function PortalProfilePage() {
  await getPortalCtx();
  const user = await getPageUser();
  return (
    <>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Profile</h1>
      <dl className="mt-6 rounded-lg border bg-card p-5">
        <dt className="text-sm text-muted-foreground">Name</dt>
        <dd className="font-medium break-words">{user.name}</dd>
        <dt className="mt-3 text-sm text-muted-foreground">Email</dt>
        <dd className="font-medium break-words">{user.email}</dd>
      </dl>
      <ul className="mt-6 flex flex-col gap-3">
        <li>
          <Link
            href="/account/security"
            className="flex min-h-11 items-center gap-3 rounded-lg border bg-card px-4 hover:bg-muted"
          >
            <ShieldCheck aria-hidden="true" className="size-5 text-primary" />
            Account security
          </Link>
        </li>
      </ul>
      <section aria-labelledby="appearance" className="mt-8">
        <h2 id="appearance" className="font-semibold">
          Appearance
        </h2>
        <ThemeSwitch className="mt-2 w-fit" />
      </section>
      <SignOutButton className="mt-8" />
    </>
  );
}
