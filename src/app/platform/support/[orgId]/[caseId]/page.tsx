import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CaseStatusForm, ReplyForm } from "@/components/support/support-forms";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { AppError } from "@/server/errors";
import { getPlatformPageCtx } from "@/server/identity";
import { getPlatformCase } from "@/server/support";
import { platformReplyAction, setCaseStatusAction } from "../../../actions";

export const metadata: Metadata = { title: "Support case" };

const date = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/** One case's thread for the platform team: reply and set the status. */
export default async function PlatformCasePage({
  params,
}: PageProps<"/platform/support/[orgId]/[caseId]">) {
  const { orgId, caseId } = await params;
  const ctx = await getPlatformPageCtx();
  const item = await getPlatformCase(ctx, { orgId, caseId }).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    throw error;
  });
  return (
    <div className="max-w-3xl">
      <p className="text-sm">
        <Link
          href="/platform/support"
          className="inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline"
        >
          All cases
        </Link>
      </p>
      <h1 className="font-heading text-3xl font-semibold tracking-tight">{item.subject}</h1>
      <p className="mt-2 text-muted-foreground">{item.orgName}</p>
      <div className="mt-4">
        <CaseStatusForm
          orgId={orgId}
          caseId={caseId}
          status={item.status}
          submit={setCaseStatusAction}
        />
      </div>
      <ol className="mt-8 flex flex-col gap-4" aria-label="Messages">
        {item.messages.map((message) => (
          <li key={message.id} className="rounded-lg border bg-card p-4">
            <p className="text-sm text-muted-foreground">
              {message.authorKind === "platform" ? "Platform team" : message.authorName},{" "}
              {date.format(message.createdAt)}
            </p>
            <p className="mt-2 whitespace-pre-wrap">{message.body}</p>
          </li>
        ))}
      </ol>
      <div className="mt-8">
        <ReplyForm extra={{ orgId, caseId }} submit={platformReplyAction} />
      </div>
    </div>
  );
}
