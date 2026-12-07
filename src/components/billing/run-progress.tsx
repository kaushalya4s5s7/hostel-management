"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { formatPaise } from "@/lib/money";
import { RUN_STATUS_LABELS, runFailureLabel } from "@/lib/billing/labels";
import type { RunView } from "@/server/billing";
import type { Result } from "@/server/errors";
import { StatTile } from "@/components/layout/stat-tile";
import { Button } from "@/components/ui/button";

type Run = Pick<
  RunView,
  | "id"
  | "status"
  | "pass"
  | "residentsExamined"
  | "invoicesIssued"
  | "creditsIssued"
  | "totalPaise"
  | "lastError"
>;

/**
 * A run's progress. While it is queued or running the page asks the server to continue it every
 * two seconds (`continueCycleRunAction` kicks the job for a few seconds and answers with the
 * counts), so the numbers move without a scheduler. The counts are announced politely. A
 * stopped run offers "Resume", a completed one "Run again": both start a new pass that bills
 * only what is missing.
 */
export function RunProgress({
  orgSlug,
  propertyId,
  periodStart,
  initial,
  canRun,
  continueRun,
  startRun,
}: {
  orgSlug: string;
  propertyId: string;
  periodStart: string;
  initial: Run;
  canRun: boolean;
  continueRun: (input: Record<string, unknown>) => Promise<Result<RunView>>;
  /** Starts the run again (a new pass). */
  startRun: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const router = useRouter();
  // The server's copy wins whenever the page is refreshed with a newer one.
  const [shown, setShown] = useState<{ from: Run; run: Run }>({ from: initial, run: initial });
  const run = shown.from === initial ? shown.run : initial;
  const setRun = (next: Run) => setShown({ from: initial, run: next });
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const stopped = useRef(false);
  const working = run.status === "queued" || run.status === "running";

  useEffect(() => {
    if (!working) return;
    stopped.current = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const result = await continueRun({ orgSlug, runId: run.id });
      if (stopped.current) return;
      if (result.ok) {
        setRun(result.data);
        if (result.data.status === "queued" || result.data.status === "running") {
          timer = setTimeout(tick, 2000);
        } else {
          router.refresh();
        }
      } else {
        setProblem(result.error.message);
      }
    };
    timer = setTimeout(tick, 500);
    return () => {
      stopped.current = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one poll loop per run and status
  }, [working, run.id]);

  function again() {
    if (pending) return;
    startTransition(async () => {
      const result = await startRun({ orgSlug, propertyId, periodStart });
      if (result.ok) {
        setProblem(null);
        router.refresh();
      } else {
        setProblem(result.error.message);
      }
    });
  }

  return (
    <section aria-labelledby="progress">
      <h2 id="progress" className="font-heading text-xl font-semibold">
        {RUN_STATUS_LABELS[run.status]}
        {run.pass > 1 ? <span className="text-muted-foreground"> · pass {run.pass}</span> : null}
      </h2>
      <div aria-live="polite" className="mt-4 grid gap-4 sm:grid-cols-3">
        <StatTile label="Residents checked" value={run.residentsExamined} />
        <StatTile label="Invoices issued" value={run.invoicesIssued} />
        <StatTile label="Invoiced" value={formatPaise(run.totalPaise)} />
      </div>
      {run.creditsIssued > 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {run.creditsIssued} credit{run.creditsIssued === 1 ? "" : "s"} issued for days billed
          after a stay ended.
        </p>
      ) : null}
      {run.status === "completed" && run.invoicesIssued === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          Nothing to bill: every resident already has an invoice for this period, or has nothing
          due.
        </p>
      ) : null}
      {run.status === "failed" ? (
        <p
          role="alert"
          className="mt-4 rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
          {runFailureLabel(run.lastError)}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      {canRun && (run.status === "failed" || run.status === "completed") ? (
        <div className="mt-5">
          <Button type="button" onClick={again} disabled={pending} variant="secondary">
            {run.status === "failed" ? "Resume" : "Run again"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
