"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import {
  importFailureLabel,
  IMPORT_STATUS_LABELS,
  IMPORT_STEPS,
  stepOf,
} from "@/lib/imports/labels";
import { formatPaise } from "@/lib/money";
import { parseRupees } from "@/lib/imports/values";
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
          onSave={(mapping, settings) => run(actions.setMapping, { mapping, ...settings })}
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
        <div className="flex flex-col gap-6">
          {batch.kind === "opening_balances" || batch.kind === "occupancy" ? (
            <ConfirmTotals
              batch={batch}
              pending={pending}
              onConfirm={(confirm) => run(actions.commit, { confirm })}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                disabled={pending || (counts?.valid ?? 0) + (counts?.duplicate ?? 0) === 0}
                onClick={() => run(actions.commit, {})}
              >
                Import {counts?.valid ?? 0} ready {(counts?.valid ?? 0) === 1 ? "row" : "rows"}
              </Button>
            </div>
          )}
          <div>
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => run(actions.runDryRun, {})}
            >
              Run the dry run again
            </Button>
          </div>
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
  onSave: (
    mapping: Record<string, string>,
    settings: { cutoverDate?: string; source?: string; note?: string },
  ) => void;
}) {
  const id = useId();
  const [mapping, setMapping] = useState<Record<string, string>>(batch.mapping);
  const [cutoverDate, setCutoverDate] = useState(batch.cutoverDate ?? "");
  const [source, setSource] = useState(batch.source ?? "");
  const [note, setNote] = useState(batch.note ?? "");
  const money = batch.kind === "opening_balances" || batch.kind === "occupancy";
  return (
    <form
      className="flex max-w-2xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(mapping, money ? { cutoverDate, source, note } : {});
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
      {money ? (
        <fieldset className="flex flex-col gap-5">
          <legend className="font-heading text-lg font-semibold">
            Where do these figures come from?
          </legend>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-cutover`}>Figures are as of (cutover date)</Label>
            <input
              id={`${id}-cutover`}
              type="date"
              required
              value={cutoverDate}
              disabled={pending}
              onChange={(event) => setCutoverDate(event.target.value)}
              className={SELECT_CLASS}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-source`}>Source (at most 120 characters)</Label>
            <input
              id={`${id}-source`}
              required
              maxLength={120}
              value={source}
              disabled={pending}
              onChange={(event) => setSource(event.target.value)}
              className={SELECT_CLASS}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-note`}>Note (at most 500 characters)</Label>
            <textarea
              id={`${id}-note`}
              required
              maxLength={500}
              rows={3}
              value={note}
              disabled={pending}
              onChange={(event) => setNote(event.target.value)}
              className="min-h-24 w-full rounded-xl border border-input bg-card px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm"
            />
          </div>
        </fieldset>
      ) : null}
      <Button type="submit" variant="secondary" disabled={pending} className="self-start">
        Save the mapping
      </Button>
    </form>
  );
}

/**
 * The control totals of an opening-balances import: the person types the count and total from
 * the old system next to the dry run's, and the commit refuses figures that differ.
 */
function ConfirmTotals({
  batch,
  pending,
  onConfirm,
}: {
  batch: BatchView;
  pending: boolean;
  onConfirm: (confirm: { count: number; totalPaise: number }) => void;
}) {
  const id = useId();
  const [count, setCount] = useState("");
  const [total, setTotal] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="flex max-w-xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const paise = parseRupees(total);
        if (!/^\d+$/.test(count.trim()) || paise === null || paise < 0) {
          return setProblem("Enter the count as a whole number and the total in rupees.");
        }
        setProblem(null);
        onConfirm({ count: Number(count.trim()), totalPaise: paise });
      }}
    >
      <h3 className="font-heading text-lg font-semibold">Confirm the totals</h3>
      <p className="text-sm text-muted-foreground">
        The dry run found {batch.controlCount ?? 0} balances adding up to{" "}
        {formatPaise(batch.controlTotalPaise ?? 0)}. Enter the count and total from the old system.
        They must match before anything is saved.
      </p>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-count`}>Number of balances in the old system</Label>
        <input
          id={`${id}-count`}
          inputMode="numeric"
          value={count}
          disabled={pending}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => setCount(event.target.value)}
          className={SELECT_CLASS}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-total`}>Total due in the old system (₹)</Label>
        <input
          id={`${id}-total`}
          inputMode="decimal"
          value={total}
          disabled={pending}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => setTotal(event.target.value)}
          className={SELECT_CLASS}
        />
      </div>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      <Button
        type="submit"
        disabled={pending || (batch.controlCount ?? 0) === 0}
        className="self-start"
      >
        Import the balances
      </Button>
    </form>
  );
}
