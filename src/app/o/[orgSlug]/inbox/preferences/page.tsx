import type { Metadata } from "next";
import Link from "next/link";
import { PreferencesForm } from "@/components/communications/preferences-form";
import { PageHeader } from "@/components/layout/page-header";
import { listPreferences } from "@/server/communications";
import { getPageCtx } from "@/server/identity";
import { orNotFound } from "../../properties/page-guard";
import { setNotificationPreferenceAction } from "../actions";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/inbox/preferences">): Promise<Metadata> {
  await getPageCtx((await params).orgSlug);
  return { title: "Notification preferences" };
}

/** The staff notification preferences (F13.3, self): per organisation. */
export default async function PreferencesPage({
  params,
}: PageProps<"/o/[orgSlug]/inbox/preferences">) {
  const ctx = await getPageCtx((await params).orgSlug);
  const rows = await orNotFound(listPreferences(ctx));
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <Link
          href={`/o/${ctx.orgSlug}/inbox`}
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          ← Inbox
        </Link>
        <PageHeader
          title="Notification preferences"
          subtitle={`What ${ctx.orgName} may email you. These apply to this organisation only.`}
        />
      </div>
      <PreferencesForm orgSlug={ctx.orgSlug} rows={rows} save={setNotificationPreferenceAction} />
    </div>
  );
}
