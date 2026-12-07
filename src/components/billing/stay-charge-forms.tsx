"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import {
  CHARGE_KINDS,
  CHARGE_KIND_LABELS,
  paiseFromRupees,
  type ChargeKindValue,
} from "@/lib/billing/charges";
import { formatDay } from "@/lib/stays";
import type { AddedStayCharge, TemplateView } from "@/server/billing";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

/**
 * Attach a recurring charge to a stay: from one of the property's templates or custom. One
 * idempotency key per form, so a double click adds one charge. It says plainly that days already
 * invoiced are not changed.
 */
export function AddStayChargeForm({
  orgSlug,
  stayId,
  billedThrough,
  templates,
  today,
  add,
}: {
  orgSlug: string;
  stayId: string;
  billedThrough: string | null;
  templates: readonly TemplateView[];
  today: string;
  add: (input: Record<string, unknown>) => Promise<Result<AddedStayCharge>>;
}) {
  const router = useRouter();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [template, setTemplate] = useState("");
  const [values, setValues] = useState({
    kind: "fee" as ChargeKindValue,
    description: "",
    rupees: "",
    effectiveFrom: today,
    effectiveTo: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const custom = template === "";
  const warn =
    billedThrough !== null && values.effectiveFrom !== "" && values.effectiveFrom < billedThrough;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const dates = {
        effectiveFrom: values.effectiveFrom,
        ...(values.effectiveTo ? { effectiveTo: values.effectiveTo } : {}),
      };
      const result = await add({
        orgSlug,
        stayId,
        idempotencyKey: key,
        ...dates,
        ...(custom
          ? {
              kind: values.kind,
              description: values.description,
              monthlyPaise: paiseFromRupees(values.rupees),
            }
          : { templateId: template }),
      });
      if (result.ok) {
        setErrors({});
        setKey(crypto.randomUUID());
        setValues({ ...values, description: "", rupees: "", effectiveTo: "" });
        setTemplate("");
        toast({ title: "Charge added." });
        router.refresh();
        return;
      }
      const messages = messagesOf(result);
      if (messages.monthlyPaise) messages.rupees = messages.monthlyPaise;
      setErrors(messages);
    });
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="mt-3 flex flex-col gap-3 rounded-xl border border-dashed p-4"
    >
      <h4 className="font-medium">Add a charge</h4>
      <FormAlert message={errors._form} />
      <SelectField
        label="From a template"
        name="template"
        value={template}
        onChange={(event) => setTemplate(event.target.value)}
        options={[
          { value: "", label: "Custom charge" },
          ...templates.map((t) => ({
            value: t.id,
            label: `${t.name} (${CHARGE_KIND_LABELS[t.kind]})`,
          })),
        ]}
        error={errors.templateId}
      />
      {custom ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <SelectField
            label="Kind"
            name="kind"
            value={values.kind}
            onChange={(event) =>
              setValues({ ...values, kind: event.target.value as ChargeKindValue })
            }
            options={CHARGE_KINDS.map((kind) => ({ value: kind, label: CHARGE_KIND_LABELS[kind] }))}
            error={errors.kind}
          />
          <TextField
            label="Description"
            name="description"
            value={values.description}
            onChange={(event) => setValues({ ...values, description: event.target.value })}
            error={errors.description}
            maxLength={120}
            autoComplete="off"
          />
          <TextField
            label="Per month (₹)"
            name="rupees"
            inputMode="decimal"
            value={values.rupees}
            onChange={(event) => setValues({ ...values, rupees: event.target.value })}
            error={errors.rupees}
            autoComplete="off"
          />
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Starts on"
          name="effectiveFrom"
          type="date"
          value={values.effectiveFrom}
          onChange={(event) => setValues({ ...values, effectiveFrom: event.target.value })}
          error={errors.effectiveFrom}
        />
        <TextField
          label="Ends on (optional)"
          name="effectiveTo"
          type="date"
          value={values.effectiveTo}
          onChange={(event) => setValues({ ...values, effectiveTo: event.target.value })}
          error={errors.effectiveTo}
          hint="The first day it no longer applies."
        />
      </div>
      <p className="text-sm text-muted-foreground">
        Days already invoiced are not changed; use an adjustment.
        {billedThrough ? ` This stay is invoiced up to ${formatDay(billedThrough)}.` : ""}
      </p>
      {warn ? (
        <p role="status" className="text-sm font-medium">
          This start is before the days already invoiced, so the charge applies only from{" "}
          {formatDay(billedThrough!)}.
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add charge"}
        </Button>
      </div>
    </form>
  );
}

/** Ends a charge on a date (the first day it no longer applies); the charge is kept. */
export function EndStayChargeForm({
  orgSlug,
  stayChargeId,
  minDate,
  end,
}: {
  orgSlug: string;
  stayChargeId: string;
  /** The earliest end date: the day after the charge started. */
  minDate: string;
  end: (input: Record<string, unknown>) => Promise<Result<{ stayChargeId: string }>>;
}) {
  const router = useRouter();
  const [date, setDate] = useState(minDate);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await end({ orgSlug, stayChargeId, effectiveTo: date });
      if (result.ok) {
        setError(null);
        toast({ title: "Charge ended." });
        router.refresh();
        return;
      }
      const messages = messagesOf(result);
      setError(messages.effectiveTo ?? messages._form ?? result.error.message);
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-wrap items-end gap-2">
      <TextField
        label="End on"
        name="effectiveTo"
        type="date"
        value={date}
        min={minDate}
        onChange={(event) => setDate(event.target.value)}
        error={error ?? undefined}
      />
      <Button type="submit" size="sm" variant="secondary" disabled={pending}>
        {pending ? "Ending…" : "End charge"}
      </Button>
    </form>
  );
}
