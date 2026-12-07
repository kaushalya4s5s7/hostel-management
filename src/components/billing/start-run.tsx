"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import type { RunPreview, StartedRun } from "@/server/billing";
import type { Result } from "@/server/errors";
import { FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";

/**
 * "Start run" for one property, in two steps: pick the period (a billing day, up to the next
 * one) and preview what the run would issue, then confirm. The preview is computed by the same
 * code as the run and writes nothing. Starting a run that is already working opens it instead;
 * a finished run starts again as a new pass that bills only what is still missing.
 */
export function StartRun({
  orgSlug,
  propertyId,
  propertyName,
  periods,
  defaultPeriod,
  preview,
  start,
}: {
  orgSlug: string;
  propertyId: string;
  propertyName: string;
  /** Billing-day dates, newest first. */
  periods: readonly string[];
  defaultPeriod: string;
  preview: (input: Record<string, unknown>) => Promise<Result<RunPreview>>;
  start: (input: Record<string, unknown>) => Promise<Result<StartedRun>>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [periodStart, setPeriodStart] = useState(defaultPeriod);
  const [shown, setShown] = useState<RunPreview | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function reset(next: boolean) {
    setOpen(next);
    if (!next) {
      setShown(null);
      setErrors({});
    }
  }

  function onPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await preview({ orgSlug, propertyId, periodStart });
      if (result.ok) {
        setErrors({});
        setShown(result.data);
        return;
      }
      setShown(null);
      setErrors(messagesOf(result));
    });
  }

  function onConfirm() {
    if (pending) return;
    startTransition(async () => {
      const result = await start({ orgSlug, propertyId, periodStart });
      if (result.ok) {
        reset(false);
        toast({ title: result.data.existing ? "That run is already working." : "Run started." });
        router.push(`/o/${orgSlug}/billing/runs/${result.data.runId}`);
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm">Start run</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Start a billing run</DialogTitle>
        <DialogDescription>
          {propertyName}: every checked-in resident gets one invoice for the period. Running it
          again later bills only what is still missing.
        </DialogDescription>
        <form onSubmit={onPreview} noValidate className="flex flex-col gap-4">
          <FormAlert message={errors._form} />
          <SelectField
            label="Period starting"
            name="periodStart"
            value={periodStart}
            onChange={(event) => {
              setPeriodStart(event.target.value);
              setShown(null);
            }}
            options={periods.map((date) => ({ value: date, label: formatDay(date) }))}
            error={errors.periodStart}
          />
          <Button type="submit" variant="secondary" disabled={pending}>
            {pending && !shown ? "Checking…" : "Preview"}
          </Button>
        </form>
        {shown ? (
          <div
            aria-live="polite"
            className="flex flex-col gap-3 rounded-xl border bg-muted/40 p-4 text-sm"
          >
            {shown.residentsToInvoice === 0 ? (
              <p>
                Nothing to bill for this period: every resident already has an invoice or has
                nothing due.
              </p>
            ) : (
              <>
                <p>
                  <strong>{shown.residentsToInvoice}</strong> resident
                  {shown.residentsToInvoice === 1 ? "" : "s"} would be invoiced
                  {shown.depositInvoices > 0
                    ? `, with ${shown.depositInvoices} deposit invoice${shown.depositInvoices === 1 ? "" : "s"}`
                    : ""}
                  , <strong>{formatPaise(shown.totalPaise)}</strong> in all.
                </p>
                <ul className="flex flex-col gap-1">
                  {shown.residents.map((row) => (
                    <li key={row.residentId} className="flex justify-between gap-4">
                      <span className="min-w-0 break-words">{row.name}</span>
                      <span className="tabular-nums">
                        {formatPaise(row.cyclePaise + row.depositPaise)}
                      </span>
                    </li>
                  ))}
                </ul>
                {shown.more ? <p className="text-muted-foreground">And more residents.</p> : null}
              </>
            )}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="secondary">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" onClick={onConfirm} disabled={pending || !shown}>
            {pending && shown ? "Starting…" : "Start run"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
