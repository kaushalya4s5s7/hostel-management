import type { Metadata } from "next";
import Link from "next/link";
import { KindBadge } from "@/components/communications/badges";
import { buttonVariants } from "@/components/ui/button";
import { formatInstant } from "@/lib/dates";
import { getNotification } from "@/server/communications";
import { getPortalCtx } from "@/server/identity";
import { orNotFound } from "@/app/o/[orgSlug]/properties/page-guard";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Inbox" };
}

/** One notification, opened: its full text, and it is marked read. */
export default async function PortalNotificationPage({
  params,
}: PageProps<"/portal/inbox/[notificationId]">) {
  const ctx = await getPortalCtx();
  const item = await orNotFound(
    getNotification(ctx, { notificationId: (await params).notificationId }),
  );
  return (
    <>
      <Link
        href="/portal/inbox"
        className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        ← Inbox
      </Link>
      <h1 className="mt-2 font-heading text-3xl font-semibold tracking-tight break-words">
        {item.title}
      </h1>
      <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <KindBadge kind={item.kind} />
        {formatInstant(item.createdAt)}
      </p>
      {item.body ? (
        <section className="mt-6 rounded-panel border bg-card p-4">
          <p className="break-words whitespace-pre-wrap">{item.body}</p>
        </section>
      ) : null}
      {item.link ? (
        <Link href={item.link} className={`${buttonVariants({ className: "min-h-11" })} mt-6`}>
          Open
        </Link>
      ) : null}
    </>
  );
}
