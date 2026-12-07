import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { NewCaseForm } from "@/components/support/support-forms";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_TIME_ZONE } from "@/lib/dates";
import { CASE_STATUS_LABELS } from "@/lib/support";
import { getPageCtx, roleAllows } from "@/server/identity";
import { listCases } from "@/server/support";
import { openCaseAction } from "./actions";

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/support">): Promise<Metadata> {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "support.open")) notFound();
  return { title: "Help" };
}

const date = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: DEFAULT_TIME_ZONE,
});

/**
 * Help (F17.2, `support.open`: owner and admin; works in every subscription status): the
 * organisation's support cases and a form to open one.
 */
export default async function SupportPage({ params }: PageProps<"/o/[orgSlug]/support">) {
  const ctx = await getPageCtx((await params).orgSlug);
  if (!roleAllows(ctx.role, "support.open")) notFound();
  const cases = await listCases(ctx);
  return (
    <div className="max-w-3xl">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">Help</h1>
      <p className="mt-2 text-muted-foreground">
        Ask the platform team a question, or request a change of plan.
      </p>

      <section aria-labelledby="cases-heading" className="mt-8">
        <h2 id="cases-heading" className="font-heading text-xl font-semibold">
          Your cases
        </h2>
        {cases.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No cases yet.</p>
        ) : (
          <ul className="mt-3 divide-y rounded-lg border">
            {cases.map((item) => (
              <li key={item.id}>
                <Link
                  href={`/o/${ctx.orgSlug}/support/${item.id}`}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-muted"
                >
                  <span className="font-medium">{item.subject}</span>
                  <span className="flex items-center gap-3 text-sm text-muted-foreground">
                    <Badge variant="secondary">{CASE_STATUS_LABELS[item.status]}</Badge>
                    {date.format(item.updatedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="new-heading" className="mt-10">
        <h2 id="new-heading" className="font-heading text-xl font-semibold">
          Open a case
        </h2>
        <div className="mt-4">
          <NewCaseForm orgSlug={ctx.orgSlug} submit={openCaseAction} />
        </div>
      </section>

      {roleAllows(ctx.role, "org.owner") ? (
        <p className="mt-10 text-sm">
          <Link
            href={`/o/${ctx.orgSlug}/support/access`}
            className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
          >
            Support access for the platform team
          </Link>
        </p>
      ) : null}
    </div>
  );
}
