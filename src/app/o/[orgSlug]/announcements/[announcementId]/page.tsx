import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { UrgentBadge } from "@/components/communications/badges";
import { EmailPanelActions } from "@/components/communications/email-panel-actions";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import { formatInstant } from "@/lib/dates";
import { deliveryErrorLabel } from "@/lib/notifications";
import { ORG_ROLE_LABELS } from "@/lib/roles";
import { deliverySummary, getAnnouncement, listFailures } from "@/server/communications";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../properties/page-guard";
import { retryFailedEmailsAction, sendAnnouncementEmailsAction } from "../actions";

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
  searchParams,
}: PageProps<"/o/[orgSlug]/announcements/[announcementId]">) {
  const { orgSlug, announcementId } = await params;
  const query = await searchParams;
  const { ctx, announcement } = await load(orgSlug, announcementId);
  const requested = Number(typeof query.failPage === "string" ? query.failPage : "1");
  const failPage = Number.isInteger(requested) && requested >= 1 ? requested : 1;
  const summary = await orNotFound(deliverySummary(ctx, { announcementId }));
  const failures = await orNotFound(listFailures(ctx, { announcementId, page: failPage }));
  const canPublish = roleAllows(ctx.role, "announcement.publish");
  const lastFailPage = Math.max(1, Math.ceil(failures.total / failures.pageSize));
  const base = `/o/${ctx.orgSlug}/announcements/${announcementId}`;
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

      <section aria-labelledby="email" className="flex flex-col gap-3">
        <h2 id="email" className="font-heading text-xl font-semibold">
          Email
        </h2>
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <StatTile label="Queued" value={summary.queued} />
          <StatTile label="Sending" value={summary.sending} />
          <StatTile label="Sent" value={summary.sent} />
          <StatTile label="Failed" value={summary.failed} />
          <StatTile label="Skipped (opted out)" value={summary.skipped} />
        </div>
        {canPublish ? (
          <EmailPanelActions
            orgSlug={ctx.orgSlug}
            announcementId={announcementId}
            waiting={summary.queued + summary.sending}
            retryable={summary.retryable}
            autoStart={query.send === "1"}
            send={sendAnnouncementEmailsAction}
            retry={retryFailedEmailsAction}
          />
        ) : null}
      </section>

      <section aria-labelledby="failures" className="flex flex-col gap-3">
        <h2 id="failures" className="font-heading text-xl font-semibold">
          Failures
        </h2>
        {failures.failures.length === 0 ? (
          <p className="text-sm text-muted-foreground">No email has failed.</p>
        ) : (
          <div className={tableClasses.panel}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Address", "Reason", "Attempts", "Last attempt"].map((heading) => (
                    <th key={heading} scope="col" className={tableClasses.th}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {failures.failures.map((failure) => (
                  <tr key={failure.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>{failure.toMasked}</td>
                    <td className={tableClasses.cell}>
                      {deliveryErrorLabel(failure.errorCode)}
                      {failure.gaveUp ? (
                        <span className="block font-medium">
                          Gave up after {failure.attempts} attempts
                        </span>
                      ) : null}
                    </td>
                    <td className={tableClasses.cell}>{failure.attempts}</td>
                    <td className={tableClasses.cell}>
                      {failure.lastAttemptAt ? formatInstant(failure.lastAttemptAt) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {lastFailPage > 1 ? (
          <nav aria-label="Failure pages" className="flex items-center gap-4 text-sm">
            {failures.page > 1 ? (
              <Link
                href={`${base}?failPage=${failures.page - 1}`}
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                Previous
              </Link>
            ) : null}
            <span className="text-muted-foreground">
              Page {failures.page} of {lastFailPage}
            </span>
            {failures.page < lastFailPage ? (
              <Link
                href={`${base}?failPage=${failures.page + 1}`}
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                Next
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
