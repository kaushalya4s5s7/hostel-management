"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import {
  FIELD_CLASS,
  FormAlert,
  focusFirstProblem,
  messagesOf,
} from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

/**
 * "Confirm exit" (F10.3): the date (today; earlier only for an owner or admin), whether the keys
 * came back, and a note. One idempotency key per form, so a double click confirms once. The
 * outcome (stay ended, bed Cleaning, last days billed) is stated before it is submitted.
 */
export function ConfirmExit({
  orgSlug,
  stayId,
  today,
  startDate,
  canBackdate,
  submit,
}: {
  orgSlug: string;
  stayId: string;
  today: string;
  startDate: string;
  canBackdate: boolean;
  submit: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const router = useRouter();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(today);
  const [keys, setKeys] = useState(false);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        stayId,
        ...(canBackdate ? { exitDate: date } : {}),
        keysReturned: keys,
        ...(note ? { note } : {}),
        idempotencyKey: key,
      });
      if (result.ok) {
        setErrors({});
        toast({ title: "Exit confirmed. The bed is now being cleaned." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex max-w-md flex-col gap-4">
      <FormAlert message={errors._form ?? errors.stayId ?? errors.idempotencyKey} />
      <p className="text-sm text-muted-foreground">
        Confirming ends the stay on the exit date, marks the resident as moved out, puts the bed in
        Cleaning and settles the rent: days billed after the exit are credited and days never billed
        are invoiced.
      </p>
      {canBackdate ? (
        <TextField
          label="Exit date"
          type="date"
          name="exitDate"
          min={startDate}
          max={today}
          value={date}
          onChange={(event) => setDate(event.target.value)}
          error={errors.exitDate}
        />
      ) : (
        <p className="text-sm">
          Exit date: <strong>today</strong>
        </p>
      )}
      <div className="flex items-center gap-3">
        <input
          id={`${id}-keys`}
          type="checkbox"
          checked={keys}
          onChange={(event) => setKeys(event.target.checked)}
          className="size-5"
        />
        <Label htmlFor={`${id}-keys`}>Keys returned</Label>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-note`}>Note (optional)</Label>
        <textarea
          id={`${id}-note`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={500}
          rows={3}
          aria-invalid={errors.note ? true : undefined}
          className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
        />
        {errors.note ? <p className="text-sm text-destructive">{errors.note}</p> : null}
      </div>
      <div>
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Confirming…" : "Confirm exit"}
        </Button>
      </div>
    </form>
  );
}
