import type { Metadata } from "next";
import Link from "next/link";
import { InboxList } from "@/components/communications/inbox-list";
import { MarkAllRead } from "@/components/communications/mark-all-read";
import { PageHeader } from "@/components/layout/page-header";
import { listInbox } from "@/server/communications";
import { getPageCtx } from "@/server/identity";
import { orNotFound } from "../properties/page-guard";
import { markNotificationsReadAction } from "./actions";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/inbox">): Promise<Metadata> {
  await getPageCtx((await params).orgSlug);
  return { title: "Inbox" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** The staff inbox (F13.2, self): every role has one, per organisation. */
export default async function InboxPage({ params, searchParams }: PageProps<"/o/[orgSlug]/inbox">) {
  const ctx = await getPageCtx((await params).orgSlug);
  const query = await searchParams;
  const unreadOnly = query.unread === "1";
  const requested = Number(typeof query.page === "string" ? query.page : "1");
  const inbox = await orNotFound(
    listInbox(ctx, {
      unreadOnly,
      page: Number.isInteger(requested) && requested >= 1 ? requested : 1,
    }),
  );
  const base = `/o/${ctx.orgSlug}/inbox`;
  const suffix = unreadOnly ? "&unread=1" : "";
  const lastPage = Math.max(1, Math.ceil(inbox.total / inbox.pageSize));
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader
        title="Inbox"
        subtitle={inbox.unread > 0 ? `${inbox.unread} unread` : "Everything you were told is here."}
        actions={
          inbox.unread > 0 ? (
            <MarkAllRead orgSlug={ctx.orgSlug} submit={markNotificationsReadAction} />
          ) : undefined
        }
      />
      <nav aria-label="Filter" className="flex flex-wrap items-center gap-4">
        <Link
          href={base}
          aria-current={unreadOnly ? undefined : "page"}
          className={LINK_CLASS + (unreadOnly ? "" : " font-semibold")}
        >
          All
        </Link>
        <Link
          href={`${base}?unread=1`}
          aria-current={unreadOnly ? "page" : undefined}
          className={LINK_CLASS + (unreadOnly ? " font-semibold" : "")}
        >
          Unread only
        </Link>
        <Link href={`${base}/preferences`} className={LINK_CLASS}>
          Preferences
        </Link>
      </nav>
      <InboxList items={inbox.items} base={base} unreadOnly={unreadOnly} />
      {lastPage > 1 ? (
        <nav aria-label="Pages" className="flex items-center gap-4 text-sm">
          {inbox.page > 1 ? (
            <Link href={`${base}?page=${inbox.page - 1}${suffix}`} className={LINK_CLASS}>
              Previous
            </Link>
          ) : null}
          <span className="text-muted-foreground">
            Page {inbox.page} of {lastPage}
          </span>
          {inbox.page < lastPage ? (
            <Link href={`${base}?page=${inbox.page + 1}${suffix}`} className={LINK_CLASS}>
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
