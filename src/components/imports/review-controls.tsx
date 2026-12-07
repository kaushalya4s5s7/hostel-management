"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import type { Result } from "@/server/errors";
import { Button, buttonVariants } from "@/components/ui/button";

type Action = (input: Record<string, unknown>) => Promise<Result<unknown>>;

/** The decision on one duplicate row: skip it (the default) or create it anyway. */
export function RowResolution({
  orgSlug,
  batchId,
  rowNumber,
  value,
  action,
}: {
  orgSlug: string;
  batchId: string;
  rowNumber: number;
  value: "skip" | "create";
  action: Action;
}) {
  const router = useRouter();
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="sr-only">
        Decision for row {rowNumber}
      </label>
      <select
        id={id}
        defaultValue={value}
        disabled={pending}
        aria-invalid={problem ? true : undefined}
        onChange={(event) => {
          const resolution = event.target.value;
          startTransition(async () => {
            const result = await action({
              orgSlug,
              batchId,
              resolutions: [{ rowNumber, resolution }],
            });
            if (result.ok) {
              setProblem(null);
              router.refresh();
            } else setProblem(result.error.message);
          });
        }}
        className="h-11 min-w-0 rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm"
      >
        <option value="skip">Skip this row</option>
        <option value="create">Create it anyway</option>
      </select>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** Skip all duplicates, download the report, cancel the import. */
export function BatchActions({
  orgSlug,
  batchId,
  canResolve,
  canCancel,
  hasReport,
  skipAll,
  cancel,
}: {
  orgSlug: string;
  batchId: string;
  canResolve: boolean;
  canCancel: boolean;
  hasReport: boolean;
  skipAll: Action;
  cancel: Action;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  function run(action: Action, input: Record<string, unknown>) {
    if (pending) return;
    startTransition(async () => {
      const result = await action({ orgSlug, batchId, ...input });
      if (result.ok) {
        setProblem(null);
        setConfirming(false);
        router.refresh();
      } else setProblem(result.error.message);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {canResolve ? (
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={() => run(skipAll, { all: "skip" })}
          >
            Skip all duplicates
          </Button>
        ) : null}
        {hasReport ? (
          <a
            href={`/api/import-batches/${batchId}/report?org=${orgSlug}`}
            className={buttonVariants({ variant: "outline" })}
          >
            Download report
          </a>
        ) : null}
        {canCancel && !confirming ? (
          <Button type="button" variant="ghost" onClick={() => setConfirming(true)}>
            Cancel import
          </Button>
        ) : null}
        {canCancel && confirming ? (
          <>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={() => run(cancel, {})}
            >
              Yes, cancel this import
            </Button>
            <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
              Keep it
            </Button>
          </>
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
