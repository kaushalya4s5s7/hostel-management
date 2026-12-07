"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import {
  CHARGE_KINDS,
  CHARGE_KIND_LABELS,
  paiseFromRupees,
  takesOff,
  type ChargeKindValue,
} from "@/lib/billing/charges";
import { formatPaise } from "@/lib/money";
import type { IssuedAdhoc, TemplateView } from "@/server/billing";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

interface Line {
  id: number;
  kind: ChargeKindValue;
  description: string;
  rupees: string;
  templateId: string;
}

const MAX_LINES = 20;

/**
 * The ad-hoc invoice form (F7.2): a due date and 1 to 20 lines in rupees, picked from the
 * property's templates or typed. Shows the total as it will be issued; one idempotency key per
 * form, so a double click issues one invoice. Errors sit next to their line or field.
 */
export function AdhocForm({
  orgSlug,
  residentId,
  propertyId,
  templates,
  today,
  issue,
}: {
  orgSlug: string;
  residentId: string;
  propertyId: string;
  templates: readonly TemplateView[];
  today: string;
  issue: (input: Record<string, unknown>) => Promise<Result<IssuedAdhoc>>;
}) {
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [nextId, setNextId] = useState(2);
  const [dueDate, setDueDate] = useState(today);
  const [lines, setLines] = useState<Line[]>([
    { id: 1, kind: "fee", description: "", rupees: "", templateId: "" },
  ]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  const total = lines.reduce((sum, line) => {
    const paise = paiseFromRupees(line.rupees) ?? 0;
    return sum + (takesOff(line.kind) ? -paise : paise);
  }, 0);

  const change = (id: number, patch: Partial<Line>) =>
    setLines((current) => current.map((line) => (line.id === id ? { ...line, ...patch } : line)));

  function pick(id: number, templateId: string) {
    const template = templates.find((t) => t.id === templateId);
    change(
      id,
      template
        ? {
            templateId,
            kind: template.kind,
            description: template.name,
            rupees: String(template.monthlyPaise / 100),
          }
        : { templateId: "" },
    );
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await issue({
        orgSlug,
        residentId,
        propertyId,
        dueDate,
        idempotencyKey: key,
        lines: lines.map((line) => ({
          kind: line.kind,
          description: line.description,
          amountPaise: paiseFromRupees(line.rupees),
          ...(line.templateId ? { templateId: line.templateId } : {}),
        })),
      });
      if (result.ok) {
        toast({ title: `Invoice ${result.data.number} issued.` });
        router.push(`/o/${orgSlug}/billing/invoices/${result.data.invoiceId}`);
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <FormAlert message={errors._form ?? errors.residentId ?? errors.lines} />
      <TextField
        label="Due date"
        name="dueDate"
        type="date"
        min={today}
        value={dueDate}
        onChange={(event) => setDueDate(event.target.value)}
        error={errors.dueDate}
      />
      <fieldset className="flex flex-col gap-4">
        <legend className="font-medium">Lines</legend>
        {lines.map((line, index) => (
          <div key={line.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
            <p className="text-sm font-medium">Line {index + 1}</p>
            {templates.length > 0 ? (
              <SelectField
                label="From a template"
                name={`template-${line.id}`}
                value={line.templateId}
                onChange={(event) => pick(line.id, event.target.value)}
                options={[
                  { value: "", label: "Custom line" },
                  ...templates.map((t) => ({ value: t.id, label: t.name })),
                ]}
                error={errors[`lines.${index}.templateId`]}
              />
            ) : null}
            <div className="grid gap-3 sm:grid-cols-[1fr_2fr_1fr]">
              <SelectField
                label="Kind"
                name={`kind-${line.id}`}
                value={line.kind}
                onChange={(event) =>
                  change(line.id, { kind: event.target.value as ChargeKindValue })
                }
                options={CHARGE_KINDS.map((kind) => ({
                  value: kind,
                  label: CHARGE_KIND_LABELS[kind],
                }))}
                error={errors[`lines.${index}.kind`]}
              />
              <TextField
                label="Description"
                name={`description-${line.id}`}
                value={line.description}
                onChange={(event) => change(line.id, { description: event.target.value })}
                error={errors[`lines.${index}.description`]}
                maxLength={120}
                autoComplete="off"
              />
              <TextField
                label="Amount (₹)"
                name={`amount-${line.id}`}
                inputMode="decimal"
                value={line.rupees}
                onChange={(event) => change(line.id, { rupees: event.target.value })}
                error={errors[`lines.${index}.amountPaise`]}
                autoComplete="off"
              />
            </div>
            {lines.length > 1 ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setLines((current) => current.filter((l) => l.id !== line.id))}
                >
                  Remove line {index + 1}
                </Button>
              </div>
            ) : null}
          </div>
        ))}
        <div>
          <Button
            type="button"
            variant="secondary"
            disabled={lines.length >= MAX_LINES}
            onClick={() => {
              setLines((current) => [
                ...current,
                { id: nextId, kind: "fee", description: "", rupees: "", templateId: "" },
              ]);
              setNextId(nextId + 1);
            }}
          >
            Add a line
          </Button>
        </div>
      </fieldset>
      <p aria-live="polite" className="text-lg font-semibold tabular-nums">
        Total {formatPaise(total)}
      </p>
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Issuing…" : "Issue invoice"}
        </Button>
      </div>
    </form>
  );
}
