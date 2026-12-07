import type { Metadata } from "next";
import Link from "next/link";
import { KindBadge } from "@/components/communications/badges";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { formatInstant } from "@/lib/dates";
import { getNotification } from "@/server/communications";
import { getPageCtx } from "@/server/identity";
import { orNotFound } from "../../properties/page-guard";

export async function generateMetadata(): Promise<Metadata> {
  return { title: "Inbox" };
}

/** One notification, opened: its full text, and it is marked read. */
export default async function NotificationPage({
  params,
}: PageProps<"/o/[orgSlug]/inbox/[notificationId]">) {
  const { orgSlug, notificationId } = await params;
  const ctx = await getPageCtx(orgSlug);
  const item = await orNotFound(getNotification(ctx, { notificationId }));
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
          title={<span className="break-words">{item.title}</span>}
          subtitle={formatInstant(item.createdAt)}
          actions={<KindBadge kind={item.kind} />}
        />
      </div>
      {item.body ? (
        <section className="rounded-panel border bg-card p-5">
          <p className="break-words whitespace-pre-wrap">{item.body}</p>
        </section>
      ) : null}
      {item.link ? (
        <div>
          <Link href={item.link} className={buttonVariants()}>
            Open
          </Link>
        </div>
      ) : null}
    </div>
  );
}
