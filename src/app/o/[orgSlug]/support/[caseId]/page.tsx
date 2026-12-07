import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ReplyForm } from "@/components/support/support-forms";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { CASE_STATUS_LABELS } from "@/lib/support";
import { AppError } from "@/server/errors";
import { getPageCtx, roleAllows } from "@/server/identity";
import { getCase } from "@/server/support";
import { replyToCaseAction } from "../actions";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = { title: "Support case" };

const date = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/** One case and its thread (F17.2). Another organisation's case is the 404 page. */
export default async function CasePage({ params }: PageProps<"/o/[orgSlug]/support/[caseId]">) {
  const { orgSlug, caseId } = await params;
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "support.open")) notFound();
  const item = await getCase(ctx, { caseId }).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    throw error;
  });
  return (
    <div className="max-w-3xl">
      <p className="text-sm">
        <Link
          href={`/o/${ctx.orgSlug}/support`}
          className="inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline"
        >
          All cases
        </Link>
      </p>
      <PageHeader
        title={item.subject}
        subtitle={
          <>
            <Badge variant="secondary">{CASE_STATUS_LABELS[item.status]}</Badge>
          </>
        }
      />
      <ol className="mt-8 flex flex-col gap-4" aria-label="Messages">
        {item.messages.map((message) => (
          <li key={message.id} className="rounded-panel border bg-card p-4">
            <p className="text-sm text-muted-foreground">
              {message.authorKind === "platform" ? "Platform team" : message.authorName},{" "}
              {date.format(message.createdAt)}
            </p>
            <p className="mt-2 whitespace-pre-wrap">{message.body}</p>
          </li>
        ))}
      </ol>
      <div className="mt-8">
        <ReplyForm extra={{ orgSlug: ctx.orgSlug, caseId }} submit={replyToCaseAction} />
      </div>
    </div>
  );
}
