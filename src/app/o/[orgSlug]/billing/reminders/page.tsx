import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { RetryReminders } from "@/components/communications/retry-reminders";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { StatTile } from "@/components/layout/stat-tile";
import { tableClasses } from "@/components/layout/table-classes";
import { formatInstant } from "@/lib/dates";
import { DELIVERY_STATUS_LABELS, deliveryErrorLabel } from "@/lib/notifications";
import { reminderTitle } from "@/lib/reminders";
import { listReminderFailures } from "@/server/communications";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../properties/page-guard";
import { retryReminderEmailsAction } from "./actions";

async function sectionCtx(orgSlug: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  return ctx;
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/billing/reminders">): Promise<Metadata> {
  await sectionCtx((await params).orgSlug);
  return { title: "Reminder emails" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/**
 * Failed and bounced dues reminder emails (`ledger.view`, finance staff): why, how many attempts
 * and when, with counts for the last 30 days and "Retry all failed" (`billing.invoice`).
 */
export default async function ReminderFailuresPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/billing/reminders">) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const ctx = await sectionCtx(orgSlug);
  const requested = Number(typeof query.page === "string" ? query.page : "1");
  const page = Number.isInteger(requested) && requested >= 1 ? requested : 1;
  const result = await orNotFound(listReminderFailures(ctx, { page }));
  const base = `/o/${ctx.orgSlug}/billing`;
  const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Billing
        </Link>
        <PageHeader
          className="mt-2"
          title="Reminder emails"
          subtitle="Dues reminder emails that failed or bounced, and how the last 30 days went."
        />
      </div>

      <section aria-labelledby="counts" className="flex flex-col gap-3">
        <h2 id="counts" className="font-heading text-xl font-semibold">
          Last 30 days
        </h2>
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {(["queued", "sent", "failed", "bounced", "skipped", "sending"] as const).map(
            (status) => (
              <StatTile
                key={status}
                label={DELIVERY_STATUS_LABELS[status]}
                value={result.counts[status]}
              />
            ),
          )}
        </div>
        {roleAllows(ctx.role, "billing.invoice") ? (
          <RetryReminders
            orgSlug={ctx.orgSlug}
            retryable={result.retryable}
            label="Retry all failed"
            retry={retryReminderEmailsAction}
          />
        ) : null}
      </section>

      <section aria-labelledby="failures" className="flex flex-col gap-3">
        <h2 id="failures" className="font-heading text-xl font-semibold">
          Failures
        </h2>
        {result.failures.length === 0 ? (
          <EmptyState title="No failed reminders">
            Reminder emails that fail or bounce appear here.
          </EmptyState>
        ) : (
          <div className={tableClasses.panel}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  {["Invoice", "Reminder", "Address", "Reason", "Attempts", "Last attempt"].map(
                    (heading) => (
                      <th key={heading} scope="col" className={tableClasses.th}>
                        {heading}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {result.failures.map((failure) => (
                  <tr key={failure.id} className={tableClasses.row}>
                    <td className={tableClasses.cell}>
                      <Link
                        href={`${base}/invoices/${failure.invoiceId}`}
                        className="font-medium text-primary underline-offset-4 hover:underline"
                      >
                        {failure.invoiceNumber}
                      </Link>
                    </td>
                    <td className={tableClasses.cell}>
                      {failure.stage === null ? "—" : reminderTitle(failure.stage)}
                    </td>
                    <td className={tableClasses.cell}>{failure.toMasked}</td>
                    <td className={tableClasses.cell}>
                      {DELIVERY_STATUS_LABELS[failure.status]}:{" "}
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
        {lastPage > 1 ? (
          <nav aria-label="Failure pages" className="flex items-center gap-4 text-sm">
            {result.page > 1 ? (
              <Link
                href={`${base}/reminders?page=${result.page - 1}`}
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                Previous
              </Link>
            ) : null}
            <span className="text-muted-foreground">
              Page {result.page} of {lastPage}
            </span>
            {result.page < lastPage ? (
              <Link
                href={`${base}/reminders?page=${result.page + 1}`}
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
