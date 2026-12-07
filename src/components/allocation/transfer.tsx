"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { paiseToRupees, rupeesToPaise } from "@/lib/money";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { FIELD_CLASS, FormAlert, numberOrNull, SelectField } from "@/components/inventory/form-kit";
import type { VacantBed } from "./types";
import { focusWhenReady } from "@/lib/focus";

/**
 * "Transfer" on a checked-in stay (F3.3): a vacant bed of the property chosen above, the
 * effective date (today; earlier only with `stay.backdate`), a reason and the new monthly rate
 * (pre-filled with the current one). The submit carries one idempotency key. When the bed was
 * just taken the dialog keeps its input and says to pick another bed.
 */
export function Transfer({
  orgSlug,
  stayId,
  currentRatePaise,
  beds,
  propertyChosen,
  today,
  canBackdate,
  submit,
}: {
  orgSlug: string;
  stayId: string;
  currentRatePaise: number;
  beds: readonly VacantBed[];
  propertyChosen: boolean;
  today: string;
  canBackdate: boolean;
  submit: (input: Record<string, unknown>) => Promise<Result<{ stayId: string }>>;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [toBedId, setToBedId] = useState("");
  const [effective, setEffective] = useState(today);
  const [reason, setReason] = useState("");
  const [rate, setRate] = useState(String(paiseToRupees(currentRatePaise)));
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const rupees = numberOrNull(rate);
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        stayId,
        toBedId,
        ...(canBackdate ? { effectiveDate: effective } : {}),
        reason,
        ...(rupees === null ? {} : { newRatePaise: rupeesToPaise(rupees) }),
        idempotencyKey: key,
      });
      if (result.ok) {
        setOpen(false);
        setKey(crypto.randomUUID());
        toast({ title: "Resident transferred. The old bed is now being cleaned." });
        router.refresh();
        return;
      }
      const next: Record<string, string> = {};
      for (const [name, list] of Object.entries(result.error.fieldErrors ?? {})) {
        if (list[0]) next[name] = list[0];
      }
      if (Object.keys(next).length === 0) next.form = result.error.message;
      setErrors(next);
      focusWhenReady(() =>
        document
          .getElementById(`${id}-form`)
          ?.querySelector<HTMLElement>("[aria-invalid='true'], [role='alert']"),
      );
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setErrors({});
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          Transfer
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Transfer to another bed</DialogTitle>
        <DialogDescription>
          The current stay ends on the effective date and a new one starts on the new bed. What was
          billed before stays as it was.
        </DialogDescription>
        <form id={`${id}-form`} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={errors.form ?? errors.stayId ?? errors.idempotencyKey} />
          {propertyChosen ? null : (
            <p role="status" className="rounded-lg border bg-muted p-3 text-sm">
              Close this and choose a property under Bed to see its vacant beds.
            </p>
          )}
          <SelectField
            label="New bed"
            value={toBedId}
            onChange={(e) => setToBedId(e.target.value)}
            placeholder={beds.length === 0 ? "No vacant bed to show" : "Choose a bed"}
            options={beds.map((bed) => ({
              value: bed.id,
              label: `Room ${bed.roomNumber}, bed ${bed.bedCode}`,
            }))}
            error={errors.toBedId}
            required
          />
          {canBackdate ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-date`}>Effective date</Label>
              <Input
                id={`${id}-date`}
                type="date"
                value={effective}
                max={today}
                onChange={(e) => setEffective(e.target.value)}
                aria-invalid={errors.effectiveDate ? true : undefined}
              />
              {errors.effectiveDate ? (
                <p className="text-sm text-destructive">{errors.effectiveDate}</p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-rate`}>Monthly rent on the new bed (₹)</Label>
            <Input
              id={`${id}-rate`}
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              aria-invalid={errors.newRatePaise ? true : undefined}
            />
            {errors.newRatePaise ? (
              <p className="text-sm text-destructive">{errors.newRatePaise}</p>
            ) : null}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <textarea
              id={`${id}-reason`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              rows={3}
              required
              aria-invalid={errors.reason ? true : undefined}
              className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
            />
            {errors.reason ? <p className="text-sm text-destructive">{errors.reason}</p> : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Not now
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Transferring…" : "Transfer"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
