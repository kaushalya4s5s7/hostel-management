"use client";

import { INLINE_SUBMIT_CLASS } from "@/components/inventory/field-class";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type { BillingSettingsChange } from "@/server/billing";
import type { Result } from "@/server/errors";
import { FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * The month quarterly, semester and annual periods count from, for one property. It applies to
 * runs started after the change; invoices already issued keep their periods.
 */
export function CycleStartForm({
  orgSlug,
  propertyId,
  propertyName,
  current,
  save,
}: {
  orgSlug: string;
  propertyId: string;
  propertyName: string;
  current: number;
  save: (input: Record<string, unknown>) => Promise<Result<BillingSettingsChange>>;
}) {
  const router = useRouter();
  const [month, setMonth] = useState(String(current));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await save({ orgSlug, propertyId, cycleStartMonth: Number(month) });
      if (result.ok) {
        setErrors({});
        toast({ title: result.data.changed ? "Cycle start month saved." : "Nothing changed." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-wrap items-start gap-3">
      <div className="min-w-48 flex-1">
        <FormAlert message={errors._form} />
        <SelectField
          label={`Cycle start month for ${propertyName}`}
          name="cycleStartMonth"
          value={month}
          onChange={(event) => setMonth(event.target.value)}
          options={MONTHS.map((name, index) => ({ value: String(index + 1), label: name }))}
          hint="Quarters, semesters and years count from this month."
          error={errors.cycleStartMonth}
        />
      </div>
      <Button
        type="submit"
        disabled={pending || month === String(current)}
        className={INLINE_SUBMIT_CLASS}
      >
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
