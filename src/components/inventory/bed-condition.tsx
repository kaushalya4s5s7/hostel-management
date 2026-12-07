"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { BED_CONDITION_LABELS, BED_CONDITIONS, type BedCondition } from "@/lib/bed-state";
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
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { FIELD_CLASS, FormAlert, SelectField } from "./form-kit";

/**
 * Change a bed's condition (ready, cleaning, maintenance, blocked) with a reason (AC8). Shown to
 * every role that holds `inventory.condition`: owner, admin, warden, maintenance. Errors (a
 * bed with a stay can't be blocked) show inside the dialog.
 */
export function BedConditionControl({
  orgSlug,
  bed,
  submit,
}: {
  orgSlug: string;
  bed: { id: string; code: string; condition: BedCondition };
  submit: (input: {
    orgSlug: string;
    bedId: string;
    condition: string;
    reason: string;
  }) => Promise<Result<{ bedId: string; condition: string; changed: boolean }>>;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [condition, setCondition] = useState<BedCondition>(bed.condition);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<{ condition?: string; reason?: string; form?: string }>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ orgSlug, bedId: bed.id, condition, reason });
      if (result.ok) {
        setOpen(false);
        toast({ title: `Bed ${bed.code}: ${BED_CONDITION_LABELS[condition].toLowerCase()}.` });
        router.refresh();
        return;
      }
      const fields = result.error.fieldErrors ?? {};
      if (fields.reason?.[0] || fields.condition?.[0]) {
        setError({ reason: fields.reason?.[0], condition: fields.condition?.[0] });
        document.getElementById(`${id}-reason`)?.focus();
      } else setError({ form: result.error.message });
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setCondition(bed.condition);
          setReason("");
          setError({});
        }
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" aria-label={`Change condition of bed ${bed.code}`}>
          Condition
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Condition of bed {bed.code}</DialogTitle>
        <DialogDescription>
          Now {BED_CONDITION_LABELS[bed.condition].toLowerCase()}. Only a ready bed can be given to
          a resident. The change and your reason go in the activity log.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={error.form} />
          <SelectField
            label="Condition"
            value={condition}
            onChange={(e) => setCondition(e.target.value as BedCondition)}
            options={BED_CONDITIONS.map((value) => ({
              value,
              label: BED_CONDITION_LABELS[value],
            }))}
            error={error.condition}
          />
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <textarea
              id={`${id}-reason`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              rows={3}
              required
              aria-invalid={error.reason ? true : undefined}
              aria-describedby={error.reason ? `${id}-reason-error` : undefined}
              className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
            />
            {error.reason ? (
              <p id={`${id}-reason-error`} className="text-sm text-destructive">
                {error.reason}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Saving…" : "Save condition"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
