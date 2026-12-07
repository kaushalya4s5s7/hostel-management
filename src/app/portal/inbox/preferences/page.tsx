import type { Metadata } from "next";
import Link from "next/link";
import { PreferencesForm } from "@/components/communications/preferences-form";
import { listPreferences } from "@/server/communications";
import { getPortalCtx } from "@/server/identity";
import { orNotFound } from "@/app/o/[orgSlug]/properties/page-guard";
import { setPortalNotificationPreferenceAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Notification preferences" };
}

/** The resident's notification preferences (F13.3, self). */
export default async function PortalPreferencesPage() {
  const ctx = await getPortalCtx();
  const rows = await orNotFound(listPreferences(ctx));
  return (
    <>
      <Link
        href="/portal/inbox"
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Inbox
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight">
        Notification preferences
      </h1>
      <p className="mt-2 mb-6 text-sm text-muted-foreground">
        What {ctx.orgName} may email you. Everything also appears in your inbox.
      </p>
      <PreferencesForm rows={rows} save={setPortalNotificationPreferenceAction} />
    </>
  );
}
