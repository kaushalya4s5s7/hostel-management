import type { Metadata } from "next";
import Link from "next/link";
import { forbidden } from "next/navigation";
import { RunProgress } from "@/components/billing/run-progress";
import { PageHeader } from "@/components/layout/page-header";
import { formatDay } from "@/lib/stays";
import { getRun } from "@/server/billing";
import { getPageCtx, roleAllows } from "@/server/identity";
import { orNotFound } from "../../../properties/page-guard";
import { continueCycleRunAction, startCycleRunAction } from "../../actions";

async function load(orgSlug: string, runId: string) {
  const ctx = await getPageCtx(orgSlug);
  if (!roleAllows(ctx.role, "ledger.view")) forbidden();
  const run = await orNotFound(getRun(ctx, { runId }));
  return { ctx, run };
}

export async function generateMetadata({
  params,
}: PageProps<"/o/[orgSlug]/billing/runs/[runId]">): Promise<Metadata> {
  const { orgSlug, runId } = await params;
  const { run } = await load(orgSlug, runId);
  return { title: `Run for ${formatDay(run.periodStart)}` };
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline";

/** One cycle run: its progress (refreshing while it works), counts, total and what to do next. */
export default async function RunPage({ params }: PageProps<"/o/[orgSlug]/billing/runs/[runId]">) {
  const { orgSlug, runId } = await params;
  const { ctx, run } = await load(orgSlug, runId);
  const base = `/o/${ctx.orgSlug}/billing`;
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <Link href={base} className={LINK_CLASS}>
          ← Billing
        </Link>
        <PageHeader
          className="mt-2"
          title={`${run.propertyName}: ${formatDay(run.periodStart)}`}
          subtitle="Rent run. Every checked-in resident gets one invoice for the period."
          actions={
            <Link
              href={`${base}?property=${run.propertyId}&period=${run.periodStart}`}
              className={LINK_CLASS}
            >
              See the invoices
            </Link>
          }
        />
      </div>
      <RunProgress
        orgSlug={ctx.orgSlug}
        propertyId={run.propertyId}
        periodStart={run.periodStart}
        initial={{
          id: run.id,
          status: run.status,
          pass: run.pass,
          residentsExamined: run.residentsExamined,
          invoicesIssued: run.invoicesIssued,
          creditsIssued: run.creditsIssued,
          totalPaise: run.totalPaise,
          lastError: run.lastError,
        }}
        canRun={run.canRun}
        continueRun={continueCycleRunAction}
        startRun={startCycleRunAction}
      />
    </div>
  );
}
