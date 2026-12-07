"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import {
  CHARGE_KINDS,
  CHARGE_KIND_LABELS,
  paiseFromRupees,
  type ChargeKindValue,
} from "@/lib/billing/charges";
import { paiseToRupees, formatPaise } from "@/lib/money";
import type { SavedTemplate, TemplateView } from "@/server/billing";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

type Save = (input: Record<string, unknown>) => Promise<Result<SavedTemplate>>;
type Archive = (input: Record<string, unknown>) => Promise<Result<{ templateId: string }>>;

/**
 * One template's form: add (a property's id) or change (a template's id). The amount is typed in
 * rupees and sent in paise. Errors stay next to their field; the button is off while pending.
 */
function TemplateForm({
  orgSlug,
  target,
  initial,
  save,
  onDone,
  submitLabel,
}: {
  orgSlug: string;
  target: { propertyId: string } | { templateId: string };
  initial: { name: string; kind: ChargeKindValue; rupees: string };
  save: Save;
  onDone: () => void;
  submitLabel: string;
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await save({
        orgSlug,
        ...target,
        name: values.name,
        kind: values.kind,
        monthlyPaise: paiseFromRupees(values.rupees),
      });
      if (result.ok) {
        setErrors({});
        toast({ title: result.data.created ? "Template added." : "Template saved." });
        if (result.data.created) setValues(initial);
        onDone();
        router.refresh();
        return;
      }
      const messages = messagesOf(result);
      // The service names the amount `monthlyPaise`; the field in front of the person is rupees.
      if (messages.monthlyPaise) messages.rupees = messages.monthlyPaise;
      setErrors(messages);
    });
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-start"
    >
      <div className="sm:col-span-4">
        <FormAlert message={errors._form} />
      </div>
      <TextField
        label="Name"
        name="name"
        value={values.name}
        onChange={(event) => setValues({ ...values, name: event.target.value })}
        error={errors.name}
        maxLength={80}
        autoComplete="off"
      />
      <SelectField
        label="Kind"
        name="kind"
        value={values.kind}
        onChange={(event) => setValues({ ...values, kind: event.target.value as ChargeKindValue })}
        options={CHARGE_KINDS.map((kind) => ({ value: kind, label: CHARGE_KIND_LABELS[kind] }))}
        error={errors.kind}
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
      <div className="sm:pt-7">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/**
 * The charge templates of one property: the active ones (change, archive), the archived ones
 * (listed, not attachable) and the form to add one. Discounts and concessions are typed positive
 * and billed as a deduction.
 */
export function ChargeTemplates({
  orgSlug,
  propertyId,
  templates,
  save,
  archive,
}: {
  orgSlug: string;
  propertyId: string;
  templates: readonly TemplateView[];
  save: Save;
  archive: Archive;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const active = templates.filter((template) => !template.archived);
  const archived = templates.filter((template) => template.archived);

  function onArchive(templateId: string) {
    if (pending) return;
    startTransition(async () => {
      const result = await archive({ orgSlug, templateId });
      if (result.ok) {
        setProblem(null);
        toast({ title: "Template archived." });
        router.refresh();
        return;
      }
      setProblem(result.error.message);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      {active.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No templates yet. Add the fees, extras and discounts you attach to residents often.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {active.map((template) => (
            <li key={template.id} className="rounded-xl border bg-card p-4">
              {editing === template.id ? (
                <TemplateForm
                  orgSlug={orgSlug}
                  target={{ templateId: template.id }}
                  initial={{
                    name: template.name,
                    kind: template.kind,
                    rupees: String(paiseToRupees(template.monthlyPaise)),
                  }}
                  save={save}
                  onDone={() => setEditing(null)}
                  submitLabel="Save"
                />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="min-w-0 break-words">
                    <span className="font-medium">{template.name}</span>{" "}
                    <Badge variant="secondary">{CHARGE_KIND_LABELS[template.kind]}</Badge>{" "}
                    <span className="text-muted-foreground">
                      {formatPaise(template.monthlyPaise)} a month
                    </span>
                  </p>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setEditing(template.id)}
                    >
                      Change
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={pending}
                      onClick={() => onArchive(template.id)}
                    >
                      Archive
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {archived.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Archived: {archived.map((template) => template.name).join(", ")}. Charges already attached
          keep running.
        </p>
      ) : null}
      <div className="rounded-xl border border-dashed p-4">
        <h3 className="mb-3 font-medium">Add a template</h3>
        <TemplateForm
          orgSlug={orgSlug}
          target={{ propertyId }}
          initial={{ name: "", kind: "fee", rupees: "" }}
          save={save}
          onDone={() => undefined}
          submitLabel="Add"
        />
      </div>
    </div>
  );
}
