import type { Metadata } from "next";
import Link from "next/link";
import { forbidden, notFound } from "next/navigation";
import { AnnouncementForm } from "@/components/communications/announcement-form";
import { PageHeader } from "@/components/layout/page-header";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listProperties } from "@/server/inventory";
import {
  previewAudienceAction,
  publishAnnouncementAction,
  scheduleAnnouncementAction,
} from "../actions";

async function guard(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "announcement.view")) notFound();
  if (!roleAllows(ctx.role, "announcement.publish")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/announcements/new">): Promise<Metadata> {
  await guard((await params).orgSlug);
  return { title: "New announcement" };
}

export default async function NewAnnouncementPage({
  params,
}: PageProps<"/o/[orgSlug]/announcements/new">) {
  const ctx = await guard((await params).orgSlug);
  const { properties } = await listProperties(ctx);
  const active = properties.filter((p) => p.status === "active");
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <div>
        <Link
          href={`/o/${ctx.orgSlug}/announcements`}
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          ← Announcements
        </Link>
        <PageHeader
          title="New announcement"
          subtitle="Choose who should hear it. Everyone in the audience finds it in their inbox."
        />
      </div>
      {active.length === 0 ? (
        <p className="rounded-panel border border-dashed p-6 text-sm text-muted-foreground">
          There is no active property in your scope to announce to.
        </p>
      ) : (
        <AnnouncementForm
          orgSlug={ctx.orgSlug}
          properties={active.map((p) => ({ id: p.id, name: p.name }))}
          preview={previewAudienceAction}
          submit={publishAnnouncementAction}
          schedule={scheduleAnnouncementAction}
        />
      )}
    </div>
  );
}
