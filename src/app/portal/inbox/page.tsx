import type { Metadata } from "next";
import Link from "next/link";
import { InboxList } from "@/components/communications/inbox-list";
import { MarkAllRead } from "@/components/communications/mark-all-read";
import { listInbox } from "@/server/communications";
import { getPortalCtx } from "@/server/identity";
import { orNotFound } from "@/app/o/[orgSlug]/properties/page-guard";
import { markPortalNotificationsReadAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Inbox" };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** The resident's inbox (F13.2, self): announcements and updates, newest first. */
export default async function PortalInboxPage({ searchParams }: PageProps<"/portal/inbox">) {
  const ctx = await getPortalCtx();
  const query = await searchParams;
  const unreadOnly = query.unread === "1";
  const announcements = query.filter === "announcements";
  const requested = Number(typeof query.page === "string" ? query.page : "1");
  const inbox = await orNotFound(
    listInbox(ctx, {
      unreadOnly,
      ...(announcements ? { filter: "announcements" as const } : {}),
      page: Number.isInteger(requested) && requested >= 1 ? requested : 1,
    }),
  );
  const suffix = `${unreadOnly ? "&unread=1" : ""}${announcements ? "&filter=announcements" : ""}`;
  /** A filter link keeps the other filter (they combine). */
  const href = (next: { unread?: boolean; announcements?: boolean }) => {
    const params = new URLSearchParams();
    if (next.unread ?? unreadOnly) params.set("unread", "1");
    if (next.announcements ?? announcements) params.set("filter", "announcements");
    const text = params.toString();
    return text ? `/portal/inbox?${text}` : "/portal/inbox";
  };
  const lastPage = Math.max(1, Math.ceil(inbox.total / inbox.pageSize));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">Inbox</h1>
        {inbox.unread > 0 ? <MarkAllRead submit={markPortalNotificationsReadAction} /> : null}
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {inbox.unread > 0 ? `${inbox.unread} unread` : "Everything you were told is here."}
      </p>
      <nav aria-label="Filter" className="mt-3 flex flex-wrap items-center gap-4">
        <Link
          href={href({ unread: false, announcements: false })}
          aria-current={unreadOnly || announcements ? undefined : "page"}
          className={LINK_CLASS + (unreadOnly || announcements ? "" : " font-semibold")}
        >
          All
        </Link>
        <Link
          href={href({ unread: !unreadOnly })}
          aria-current={unreadOnly ? "page" : undefined}
          className={LINK_CLASS + (unreadOnly ? " font-semibold" : "")}
        >
          Unread only
        </Link>
        <Link
          href={href({ announcements: !announcements })}
          aria-current={announcements ? "page" : undefined}
          className={LINK_CLASS + (announcements ? " font-semibold" : "")}
        >
          Announcements
        </Link>
        <Link href="/portal/inbox/preferences" className={LINK_CLASS}>
          Preferences
        </Link>
      </nav>
      <div className="mt-4">
        <InboxList items={inbox.items} base="/portal/inbox" unreadOnly={unreadOnly} />
      </div>
      {lastPage > 1 ? (
        <nav aria-label="Pages" className="mt-6 flex items-center gap-4 text-sm">
          {inbox.page > 1 ? (
            <Link href={`/portal/inbox?page=${inbox.page - 1}${suffix}`} className={LINK_CLASS}>
              Previous
            </Link>
          ) : null}
          <span className="text-muted-foreground">
            Page {inbox.page} of {lastPage}
          </span>
          {inbox.page < lastPage ? (
            <Link href={`/portal/inbox?page=${inbox.page + 1}${suffix}`} className={LINK_CLASS}>
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
