import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Megaphone } from "lucide-react";
import { UrgentBadge } from "@/components/communications/badges";
import { CancelScheduled } from "@/components/communications/cancel-scheduled";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { tableClasses } from "@/components/layout/table-classes";
import { buttonVariants } from "@/components/ui/button";
import { formatInstant } from "@/lib/dates";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { listAnnouncements, listScheduledAnnouncements } from "@/server/communications";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../properties/page-guard";
import { cancelScheduledAnnouncementAction } from "./actions";

/** Accountant, maintenance and resident have no `announcement.view`: the section doesn't exist. */
async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "announcement.view")) notFound();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/announcements">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Announcements" };
}

const SCHEDULE_FAILURE_LABELS: Record<string, string> = {
  ORG_CLOSED: "The organisation is closed",
  ORG_READ_ONLY: "The plan had lapsed",
  PUBLISHER_NOT_ALLOWED: "The person who scheduled it can no longer publish there",
  PROPERTY_ARCHIVED: "A property was archived",
  AUDIENCE_EMPTY: "Nobody was in the audience",
  AUDIENCE_TOO_LARGE: "The audience was too large",
};

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/**
 * The announcements list (F13.1): newest first, 20 to a page. A scoped viewer sees only the
 * announcements whose properties are all in their scope.
 */
export default async function AnnouncementsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/announcements">) {
  const ctx = await sectionCtx((await params).orgSlug);
  const query = await searchParams;
  const requested = Number(typeof query.page === "string" ? query.page : "1");
  const list = await orNotFound(
    listAnnouncements(ctx, {
      page: Number.isInteger(requested) && requested >= 1 ? requested : 1,
    }),
  );
  const scheduled = await orNotFound(listScheduledAnnouncements(ctx, {}));
  const base = `/o/${ctx.orgSlug}/announcements`;
  const canPublish = roleAllows(ctx.role, "announcement.publish");
  const lastPage = Math.max(1, Math.ceil(list.total / list.pageSize));
  const newButton = canPublish ? (
    <Link href={`${base}/new`} className={buttonVariants()}>
      New announcement
    </Link>
  ) : undefined;

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="Announcements"
        subtitle={`What ${ctx.orgName} has told its people, and who has read it.`}
        actions={newButton}
      />
      <section aria-labelledby="scheduled" className="flex flex-col gap-3">
        <h2 id="scheduled" className="font-heading text-xl font-semibold">
          Scheduled
        </h2>
        {scheduled.scheduled.length === 0 ? (
          <EmptyState headingLevel={3} title="Nothing scheduled">
            Announcements you schedule for later wait here until they are sent.
          </EmptyState>
        ) : (
          <div className={tableClasses.panel}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Announcement", "Audience", "Sends", "Status"].map((heading) => (
                    <th key={heading} scope="col" className={tableClasses.th}>
                      {heading}
                    </th>
                  ))}
                  <th scope="col" className={tableClasses.th}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {scheduled.scheduled.map((item) => (
                  <tr key={item.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      {item.title}
                      {item.urgent ? (
                        <span className="ml-2">
                          <UrgentBadge />
                        </span>
                      ) : null}
                    </td>
                    <td className={tableClasses.cell}>
                      {item.properties.map((p) => p.name).join(", ")}
                      <span className="block text-muted-foreground">
                        {item.roles.map((role) => ORG_ROLE_LABELS[role]).join(", ")}
                      </span>
                    </td>
                    <td className={tableClasses.cell}>{formatInstant(item.publishAt)}</td>
                    <td className={tableClasses.cell}>
                      {item.status === "scheduled" ? "Scheduled" : null}
                      {item.status === "cancelled" ? "Cancelled" : null}
                      {item.status === "published" ? (
                        item.announcementId ? (
                          <Link href={`${base}/${item.announcementId}`} className={LINK_CLASS}>
                            Published
                          </Link>
                        ) : (
                          "Published"
                        )
                      ) : null}
                      {item.status === "failed"
                        ? `Not sent: ${SCHEDULE_FAILURE_LABELS[item.failureCode ?? ""] ?? "Unknown reason"}`
                        : null}
                    </td>
                    <td className={tableClasses.cell}>
                      {canPublish && item.status === "scheduled" ? (
                        <CancelScheduled
                          orgSlug={ctx.orgSlug}
                          scheduledAnnouncementId={item.id}
                          title={item.title}
                          cancel={cancelScheduledAnnouncementAction}
                        />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {list.announcements.length === 0 ? (
        <EmptyState icon={<Megaphone />} title="No announcements yet" action={newButton}>
          Publish one to reach the residents and staff of a property.
        </EmptyState>
      ) : (
        <div className={tableClasses.panel}>
          <table className={tableClasses.table}>
            <thead className={tableClasses.head}>
              <tr>
                {[
                  "Announcement",
                  "Audience",
                  "Published",
                  "Recipients",
                  "Read",
                  "Email failures",
                ].map((heading, index) => (
                  <th
                    key={heading}
                    scope="col"
                    className={`${tableClasses.th} ${index >= 3 ? tableClasses.numeric : ""}`}
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.announcements.map((item) => (
                <tr key={item.id} className={tableClasses.row}>
                  <td className={tableClasses.cell}>
                    <Link href={`${base}/${item.id}`} className={LINK_CLASS}>
                      {item.title}
                    </Link>
                    {item.urgent ? (
                      <span className="ml-2">
                        <UrgentBadge />
                      </span>
                    ) : null}
                  </td>
                  <td className={tableClasses.cell}>
                    {item.properties.map((p) => p.name).join(", ")}
                    <span className="block text-muted-foreground">
                      {item.roles.map((role) => ORG_ROLE_LABELS[role]).join(", ")}
                    </span>
                  </td>
                  <td className={tableClasses.cell}>
                    {formatInstant(item.publishedAt)}
                    <span className="block text-muted-foreground">{item.publishedBy}</span>
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {item.recipients}
                  </td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>{item.read}</td>
                  <td className={`${tableClasses.cell} ${tableClasses.numeric}`}>
                    {item.emailFailures}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {lastPage > 1 ? (
        <nav aria-label="Pages" className="flex items-center gap-4 text-sm">
          {list.page > 1 ? (
            <Link href={`${base}?page=${list.page - 1}`} className={LINK_CLASS}>
              Previous
            </Link>
          ) : null}
          <span className="text-muted-foreground">
            Page {list.page} of {lastPage} · {list.total} announcements
          </span>
          {list.page < lastPage ? (
            <Link href={`${base}?page=${list.page + 1}`} className={LINK_CLASS}>
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
