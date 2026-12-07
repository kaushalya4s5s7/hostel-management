"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { formatDay } from "@/lib/stays";
import type { StartedRun } from "@/server/billing";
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
 * "Start run" for one property: pick the period (a billing day, up to the next one), then
 * confirm. Starting a run that is already working opens it instead; a finished run starts again
 * as a new pass that bills only what is still missing.
 */
export function StartRun({
  orgSlug,
  propertyId,
  propertyName,
  periods,
  defaultPeriod,
  start,
}: {
  orgSlug: string;
  propertyId: string;
  propertyName: string;
  /** Billing-day dates, newest first. */
  periods: readonly string[];
  defaultPeriod: string;
  start: (input: Record<string, unknown>) => Promise<Result<StartedRun>>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [periodStart, setPeriodStart] = useState(defaultPeriod);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await start({ orgSlug, propertyId, periodStart });
      if (result.ok) {
        setErrors({});
        setOpen(false);
        toast({ title: result.data.existing ? "That run is already working." : "Run started." });
        router.push(`/o/${orgSlug}/billing/runs/${result.data.runId}`);
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">Start run</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Start a billing run</DialogTitle>
        <DialogDescription>
          {propertyName}: every checked-in resident gets one invoice for the period. Running it
          again later bills only what is still missing.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={errors._form} />
          <SelectField
            label="Period starting"
            name="periodStart"
            value={periodStart}
            onChange={(event) => setPeriodStart(event.target.value)}
            options={periods.map((date) => ({ value: date, label: formatDay(date) }))}
            error={errors.periodStart}
          />
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="secondary">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {pending ? "Starting…" : "Start run"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
