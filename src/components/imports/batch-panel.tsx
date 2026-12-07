"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import {
  importFailureLabel,
  IMPORT_STATUS_LABELS,
  IMPORT_STEPS,
  stepOf,
} from "@/lib/imports/labels";
import type { BatchView } from "@/server/imports";
import type { Result } from "@/server/errors";
import { StatTile } from "@/components/layout/stat-tile";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

type Action<T> = (input: Record<string, unknown>) => Promise<Result<T>>;

const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm";
const WORKING = new Set(["uploaded", "parsing", "validating", "committing"]);

/**
 * One batch: the stepper (Upload, Map, Dry run, Review, Commit, Report), the step that is
 * current and its form. While a job works the page asks the server to continue it every two
 * seconds (`continueImport` kicks the job for a few seconds and answers with the batch), so the
 * numbers move without a scheduler; progress is announced politely. Every form keeps its input,
 * shows its errors next to the field and disables its button while pending.
 */
export function BatchPanel({
  orgSlug,
  initial,
  actions,
}: {
  orgSlug: string;
  initial: BatchView;
  actions: {
    continueImport: Action<BatchView>;
    setMapping: Action<unknown>;
    runDryRun: Action<unknown>;
    commit: Action<unknown>;
  };
}) {
  const router = useRouter();
  const [shown, setShown] = useState<{ from: BatchView; batch: BatchView }>({
    from: initial,
    batch: initial,
  });
  // The server's copy wins whenever the page is refreshed with a newer one.
  const batch = shown.from === initial ? shown.batch : initial;
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const stopped = useRef(false);
  const working = WORKING.has(batch.status);
  const step = stepOf(batch.status);

  useEffect(() => {
    if (!working) return;
    stopped.current = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const result = await actions.continueImport({ orgSlug, batchId: batch.id });
      if (stopped.current) return;
      if (result.ok) {
        setShown({ from: initial, batch: result.data });
        if (WORKING.has(result.data.status)) timer = setTimeout(tick, 2000);
        else router.refresh();
      } else {
        setProblem(result.error.message);
      }
    };
    timer = setTimeout(tick, 500);
    return () => {
      stopped.current = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one poll loop per batch and status
  }, [working, batch.id]);

  function run(action: Action<unknown>, input: Record<string, unknown>) {
    if (pending) return;
    startTransition(async () => {
      const result = await action({ orgSlug, batchId: batch.id, ...input });
      if (result.ok) {
        setProblem(null);
        router.refresh();
      } else {
        setProblem(result.error.message);
      }
    });
  }

  const counts = batch.counts as Record<string, number> | null;
  const readOnly = !batch.canWrite;

  return (
    <section aria-labelledby="batch-progress" className="flex flex-col gap-8">
      <ol aria-label="Steps" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {IMPORT_STEPS.map((label, index) => (
          <li
            key={label}
            aria-current={index === step ? "step" : undefined}
            className={
              index === step
                ? "font-semibold text-foreground"
                : index < step
                  ? "text-muted-foreground"
                  : "text-muted-foreground/70"
            }
          >
            <span aria-hidden="true">{index < step ? "✓ " : `${index + 1}. `}</span>
            {label}
            {index < step ? <span className="sr-only"> (done)</span> : null}
          </li>
        ))}
      </ol>

      <div>
        <h2 id="batch-progress" className="font-heading text-xl font-semibold">
          {IMPORT_STATUS_LABELS[batch.status]}
        </h2>
        <div aria-live="polite" className="mt-4 grid gap-4 sm:grid-cols-4">
          {batch.status === "uploaded" || batch.status === "parsing" ? (
            <p className="text-sm text-muted-foreground sm:col-span-4">
              Reading your file. This takes a few seconds.
            </p>
          ) : null}
          {counts && batch.status !== "committed" ? (
            <>
              <StatTile label="Rows" value={counts.rows ?? 0} />
              <StatTile label="Ready" value={counts.valid ?? 0} />
              <StatTile label="Have errors" value={counts.invalid ?? 0} />
              <StatTile label="Possible duplicates" value={counts.duplicate ?? 0} />
            </>
          ) : null}
          {batch.status === "committing" ? (
            <p className="text-sm text-muted-foreground sm:col-span-4">
              Importing the ready rows. This page updates while it works.
            </p>
          ) : null}
          {batch.status === "committed" && counts ? (
            <>
              <StatTile label="Created" value={counts.created ?? 0} />
              <StatTile label="Skipped" value={counts.skipped ?? 0} />
              <StatTile label="Not imported (errors)" value={counts.failed ?? 0} />
              <StatTile label="Rows" value={counts.rows ?? 0} />
            </>
          ) : null}
        </div>
        {batch.status === "failed" || batch.status === "cancelled" ? (
          <p
            role="alert"
            className="mt-4 rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
          >
            {batch.status === "cancelled"
              ? "This import was cancelled."
              : importFailureLabel(batch.lastError)}
          </p>
        ) : null}
        {problem ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {problem}
          </p>
        ) : null}
        {readOnly ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Your plan has lapsed, so this import can be read but not changed.
          </p>
        ) : null}
      </div>

      {(batch.status === "parsed" || batch.status === "mapped" || batch.status === "validated") &&
      !readOnly ? (
        <MappingForm
          batch={batch}
          pending={pending}
          onSave={(mapping) => run(actions.setMapping, { mapping })}
        />
      ) : null}

      {batch.status === "mapped" && !readOnly ? (
        <div>
          <Button type="button" disabled={pending} onClick={() => run(actions.runDryRun, {})}>
            Run the dry run
          </Button>
          <p className="mt-2 text-sm text-muted-foreground">
            The dry run checks every row and writes nothing.
          </p>
        </div>
      ) : null}

      {batch.status === "validated" && !readOnly ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={pending || (counts?.valid ?? 0) + (counts?.duplicate ?? 0) === 0}
            onClick={() => run(actions.commit, {})}
          >
            Import {counts?.valid ?? 0} ready {(counts?.valid ?? 0) === 1 ? "row" : "rows"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={() => run(actions.runDryRun, {})}
          >
            Run the dry run again
          </Button>
        </div>
      ) : null}

      {batch.status === "failed" && batch.counts && !readOnly ? (
        <div>
          <Button type="button" disabled={pending} onClick={() => run(actions.commit, {})}>
            Continue the import
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** The columns of the file, each with a field picker; required fields are marked. */
function MappingForm({
  batch,
  pending,
  onSave,
}: {
  batch: BatchView;
  pending: boolean;
  onSave: (mapping: Record<string, string>) => void;
}) {
  const id = useId();
  const [mapping, setMapping] = useState<Record<string, string>>(batch.mapping);
  return (
    <form
      className="flex max-w-2xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(mapping);
      }}
    >
      <h3 className="font-heading text-lg font-semibold">Match the columns of your file</h3>
      <p className="text-sm text-muted-foreground">
        Fields marked * are required. A column left as &ldquo;Don&apos;t import&rdquo; is ignored.
      </p>
      {batch.headers.map((header, index) => (
        <div key={header} className="flex flex-col gap-2">
          <Label htmlFor={`${id}-${index}`}>Column &ldquo;{header}&rdquo;</Label>
          <select
            id={`${id}-${index}`}
            value={mapping[header] ?? ""}
            disabled={pending}
            onChange={(event) => setMapping({ ...mapping, [header]: event.target.value })}
            className={SELECT_CLASS}
          >
            <option value="">Don&apos;t import</option>
            {batch.fields.map((field) => (
              <option key={field.key} value={field.key}>
                {field.header}
                {field.required ? " *" : ""}
              </option>
            ))}
          </select>
        </div>
      ))}
      <Button type="submit" variant="secondary" disabled={pending} className="self-start">
        Save the mapping
      </Button>
    </form>
  );
}
