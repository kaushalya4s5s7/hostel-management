import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { UrgentBadge } from "@/components/communications/badges";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { formatInstant } from "@/lib/dates";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { getAnnouncement } from "@/server/communications";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../properties/page-guard";

async function load(orgSlug: string, announcementId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "announcement.view")) notFound();
  const announcement = await orNotFound(getAnnouncement(ctx, { announcementId }));
  return { ctx, announcement };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/announcements/[announcementId]">): Promise<Metadata> {
  const { orgSlug, announcementId } = await params;
  const { announcement } = await load(orgSlug, announcementId);
  return { title: announcement.title };
}

/** One announcement: its text and audience, and how many people got it and have read it. */
export default async function AnnouncementPage({
  params,
}: PageProps<"/o/[orgSlug]/announcements/[announcementId]">) {
  const { orgSlug, announcementId } = await params;
  const { ctx, announcement } = await load(orgSlug, announcementId);
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <Link
          href={`/o/${ctx.orgSlug}/announcements`}
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          ← Announcements
        </Link>
        <PageHeader
          title={<span className="break-words">{announcement.title}</span>}
          subtitle={`Published ${formatInstant(announcement.publishedAt)} by ${announcement.publishedBy}`}
          actions={announcement.urgent ? <UrgentBadge /> : undefined}
        />
      </div>

      <section aria-labelledby="text" className="rounded-panel border bg-card p-5">
        <h2 id="text" className="sr-only">
          Announcement
        </h2>
        <p className="break-words whitespace-pre-wrap">{announcement.body}</p>
      </section>

      <section aria-labelledby="audience" className="flex flex-col gap-2">
        <h2 id="audience" className="font-heading text-xl font-semibold">
          Audience
        </h2>
        <p className="text-sm">
          Properties: {announcement.properties.map((p) => p.name).join(", ")}
        </p>
        <p className="text-sm">
          Roles: {announcement.roles.map((role) => ORG_ROLE_LABELS[role]).join(", ")}
        </p>
      </section>

      <section aria-labelledby="in-app" className="flex flex-col gap-3">
        <h2 id="in-app" className="font-heading text-xl font-semibold">
          In-app
        </h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <StatTile label="Recipients" value={announcement.recipients} />
          <StatTile label="Read" value={announcement.read} />
          <StatTile
            label="Not yet read"
            value={Math.max(0, announcement.recipients - announcement.read)}
          />
        </div>
      </section>
    </div>
  );
}
