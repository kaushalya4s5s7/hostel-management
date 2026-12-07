"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { paiseToRupees, rupeesToPaise } from "@/lib/money";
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
import type { VacantBed } from "./types";

export const CYCLE_LABELS = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  semester: "Per semester",
  annual: "Annual",
} as const;

/**
 * "Assign" (F3.2): a vacant bed, a start date, the agreed rate and deposit (pre-filled from the
 * room type's current rate card, shown in rupees and sent in paise) and a billing cycle. The
 * submit carries one idempotency key, so a double click returns the first result. When the bed
 * was just taken the form keeps its input and says to pick another bed.
 */
export function AssignForm({
  orgSlug,
  residentId,
  beds,
  today,
  submit,
}: {
  orgSlug: string;
  residentId: string;
  beds: readonly VacantBed[];
  today: string;
  submit: (input: Record<string, unknown>) => Promise<Result<{ stayId: string }>>;
}) {
  const router = useRouter();
  const [bedId, setBedId] = useState("");
  const [startDate, setStartDate] = useState(today);
  const [rate, setRate] = useState("");
  const [deposit, setDeposit] = useState("");
  const [cycle, setCycle] = useState<keyof typeof CYCLE_LABELS>("monthly");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [errors, setErrors] = useState<FieldMessages>({});
  const [pending, startTransition] = useTransition();

  function chooseBed(id: string) {
    setBedId(id);
    const bed = beds.find((b) => b.id === id);
    if (bed?.monthlyPaise != null) setRate(String(paiseToRupees(bed.monthlyPaise)));
    if (bed?.depositPaise != null) setDeposit(String(paiseToRupees(bed.depositPaise)));
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const rupees = numberOrNull(rate);
    const depositRupees = numberOrNull(deposit);
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        residentId,
        bedId,
        startDate,
        // A blank field is sent as nothing, so the service names the field.
        ...(rupees === null ? {} : { monthlyRatePaise: rupeesToPaise(rupees) }),
        ...(depositRupees === null ? {} : { depositPaise: rupeesToPaise(depositRupees) }),
        billingCycle: cycle,
        idempotencyKey: key,
      });
      if (result.ok) {
        setErrors({});
        setKey(crypto.randomUUID());
        toast({ title: "Bed assigned. The resident is expected on the start date." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(form);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormAlert message={errors._form ?? errors.residentId ?? errors.idempotencyKey} />
      <SelectField
        label="Vacant bed"
        value={bedId}
        onChange={(e) => chooseBed(e.target.value)}
        placeholder={beds.length === 0 ? "No vacant bed in this property" : "Choose a bed"}
        options={beds.map((bed) => ({
          value: bed.id,
          label: `Room ${bed.roomNumber}, bed ${bed.bedCode}`,
        }))}
        error={errors.bedId}
        required
      />
      <div className="flex flex-col gap-2">
        <Label htmlFor="assign-start">Arrives on</Label>
        <Input
          id="assign-start"
          type="date"
          value={startDate}
          min={today}
          onChange={(e) => setStartDate(e.target.value)}
          aria-invalid={errors.startDate ? true : undefined}
          required
        />
        {errors.startDate ? <p className="text-sm text-destructive">{errors.startDate}</p> : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="assign-rate">Monthly rent (₹)</Label>
          <Input
            id="assign-rate"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            aria-invalid={errors.monthlyRatePaise ? true : undefined}
            required
          />
          {errors.monthlyRatePaise ? (
            <p className="text-sm text-destructive">{errors.monthlyRatePaise}</p>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="assign-deposit">Deposit (₹)</Label>
          <Input
            id="assign-deposit"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={deposit}
            onChange={(e) => setDeposit(e.target.value)}
            aria-invalid={errors.depositPaise ? true : undefined}
            required
          />
          {errors.depositPaise ? (
            <p className="text-sm text-destructive">{errors.depositPaise}</p>
          ) : null}
        </div>
      </div>
      <SelectField
        label="Billing cycle"
        value={cycle}
        onChange={(e) => setCycle(e.target.value as keyof typeof CYCLE_LABELS)}
        options={Object.entries(CYCLE_LABELS).map(([value, label]) => ({ value, label }))}
        error={errors.billingCycle}
      />
      <Button type="submit" className="self-start" disabled={pending} aria-disabled={pending}>
        {pending ? "Assigning…" : "Assign bed"}
      </Button>
    </form>
  );
}
