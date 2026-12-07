"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import {
  focusFirstProblem,
  FormAlert,
  messagesOf,
  numberOrNull,
  SelectField,
  type FieldMessages,
} from "@/components/inventory/form-kit";

/**
 * "Hold bed" (F3.1): a vacant bed of the chosen property, from a date, for a number of hours
 * (blank: the property's hold policy). A conflict keeps the input and says what to do next.
 */
export function HoldForm({
  orgSlug,
  residentId,
  beds,
  today,
  submit,
}: {
  orgSlug: string;
  residentId: string;
  beds: readonly { id: string; label: string }[];
  today: string;
  submit: (
    input: Record<string, unknown>,
  ) => Promise<Result<{ stayId: string; existing: boolean }>>;
}) {
  const router = useRouter();
  const [bedId, setBedId] = useState("");
  const [startDate, setStartDate] = useState(today);
  const [hours, setHours] = useState("");
  const [errors, setErrors] = useState<FieldMessages>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        residentId,
        bedId,
        startDate,
        ...(numberOrNull(hours) === null ? {} : { hours: numberOrNull(hours) }),
      });
      if (result.ok) {
        setErrors({});
        toast({ title: result.data.existing ? "This bed is already on hold." : "Bed held." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(form);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormAlert message={errors._form ?? errors.residentId} />
      <SelectField
        label="Vacant bed"
        value={bedId}
        onChange={(e) => setBedId(e.target.value)}
        placeholder={beds.length === 0 ? "No vacant bed in this property" : "Choose a bed"}
        options={beds.map((bed) => ({ value: bed.id, label: bed.label }))}
        error={errors.bedId}
        required
      />
      <div className="flex flex-col gap-2">
        <Label htmlFor="hold-start">From</Label>
        <Input
          id="hold-start"
          type="date"
          value={startDate}
          min={today}
          onChange={(e) => setStartDate(e.target.value)}
          aria-invalid={errors.startDate ? true : undefined}
          required
        />
        {errors.startDate ? <p className="text-sm text-destructive">{errors.startDate}</p> : null}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="hold-hours">Hold for (hours)</Label>
        <Input
          id="hold-hours"
          type="number"
          inputMode="numeric"
          min={1}
          max={720}
          value={hours}
          onChange={(e) => setHours(e.target.value)}
          aria-invalid={errors.hours ? true : undefined}
        />
        <p className="text-sm text-muted-foreground">
          Leave blank to use the property&apos;s hold policy.
        </p>
        {errors.hours ? <p className="text-sm text-destructive">{errors.hours}</p> : null}
      </div>
      <Button type="submit" className="self-start" disabled={pending} aria-disabled={pending}>
        {pending ? "Holding…" : "Hold bed"}
      </Button>
    </form>
  );
}
