"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { ID_DOC_TYPE_LABELS, ID_DOC_TYPES } from "@/lib/residents";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import {
  FormAlert,
  SelectField,
  focusFirstProblem,
  messagesOf,
} from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

export interface ResidentFormValues {
  fullName: string;
  phone: string;
  email: string;
  emergencyName: string;
  emergencyPhone: string;
  emergencyRelation: string;
  idDocType: string;
  idNumber: string;
  preferredPropertyId: string;
  notes: string;
}

export const NEW_RESIDENT: ResidentFormValues = {
  fullName: "",
  phone: "",
  email: "",
  emergencyName: "",
  emergencyPhone: "",
  emergencyRelation: "",
  idDocType: "none",
  idNumber: "",
  preferredPropertyId: "",
  notes: "",
};

/**
 * Create or edit a resident (AC1). The ID number is typed here but only its last 4 characters
 * are ever stored; when editing, the stored last 4 is shown and a blank field keeps it.
 * Keeps the input after a failure, focuses the first error, one request per double click.
 */
export function ResidentForm({
  orgSlug,
  residentId,
  initial,
  properties,
  idLast4,
  readOnly = false,
  submit,
}: {
  orgSlug: string;
  /** Present when editing. */
  residentId?: string;
  initial: ResidentFormValues;
  properties: readonly { id: string; name: string }[];
  idLast4?: string | null;
  readOnly?: boolean;
  submit: (input: Record<string, unknown>) => Promise<Result<{ residentId: string }>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const set = (key: keyof ResidentFormValues) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || readOnly) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        ...(residentId ? { residentId } : {}),
        ...values,
      });
      if (result.ok) {
        setErrors({});
        toast({ title: residentId ? "Resident saved." : `${values.fullName.trim()} is added.` });
        if (residentId) router.refresh();
        else router.push(`/o/${orgSlug}/residents/${result.data.residentId}`);
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex max-w-2xl flex-col gap-6">
      <FormAlert message={errors._form} />
      <fieldset disabled={readOnly} className="flex flex-col gap-5">
        <legend className="sr-only">Resident</legend>
        <TextField
          label="Full name"
          name="fullName"
          value={values.fullName}
          onChange={set("fullName")}
          error={errors.fullName}
          autoComplete="off"
          required
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="Phone"
            name="phone"
            type="tel"
            value={values.phone}
            onChange={set("phone")}
            error={errors.phone}
            hint="Indian numbers by default; add +44… for another country."
            autoComplete="off"
            required
          />
          <TextField
            label="Email (optional)"
            name="email"
            type="email"
            value={values.email}
            onChange={set("email")}
            error={errors.email}
            hint="Needed to invite them to the resident portal."
            autoComplete="off"
          />
        </div>
        <SelectField
          label="Preferred property"
          name="preferredPropertyId"
          value={values.preferredPropertyId}
          onChange={set("preferredPropertyId")}
          options={[
            { value: "", label: "No preference" },
            ...properties.map((p) => ({ value: p.id, label: p.name })),
          ]}
          error={errors.preferredPropertyId}
        />
      </fieldset>

      <fieldset disabled={readOnly} className="flex flex-col gap-5">
        <legend className="font-heading text-lg font-semibold">Emergency contact</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="Name"
            name="emergencyName"
            value={values.emergencyName}
            onChange={set("emergencyName")}
            error={errors.emergencyName}
            autoComplete="off"
          />
          <TextField
            label="Phone"
            name="emergencyPhone"
            type="tel"
            value={values.emergencyPhone}
            onChange={set("emergencyPhone")}
            error={errors.emergencyPhone}
            autoComplete="off"
          />
          <TextField
            label="Relation"
            name="emergencyRelation"
            value={values.emergencyRelation}
            onChange={set("emergencyRelation")}
            error={errors.emergencyRelation}
            autoComplete="off"
          />
        </div>
      </fieldset>

      <fieldset disabled={readOnly} className="flex flex-col gap-5">
        <legend className="font-heading text-lg font-semibold">Identity</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField
            label="ID type"
            name="idDocType"
            value={values.idDocType}
            onChange={set("idDocType")}
            options={ID_DOC_TYPES.map((type) => ({ value: type, label: ID_DOC_TYPE_LABELS[type] }))}
            error={errors.idDocType}
            hint="Aadhaar numbers are never asked for or kept."
          />
          <TextField
            label="ID number"
            name="idNumber"
            value={values.idNumber}
            onChange={set("idNumber")}
            error={errors.idNumber}
            hint={
              idLast4
                ? `Only the last 4 characters are kept (now ends ${idLast4}). Leave blank to keep it.`
                : "Only the last 4 characters are kept."
            }
            autoComplete="off"
          />
        </div>
        <TextField
          label="Notes (optional)"
          name="notes"
          value={values.notes}
          onChange={set("notes")}
          error={errors.notes}
          autoComplete="off"
        />
      </fieldset>

      {readOnly ? null : (
        <Button type="submit" disabled={pending} aria-disabled={pending} className="self-start">
          {pending ? "Saving…" : residentId ? "Save changes" : "Add resident"}
        </Button>
      )}
    </form>
  );
}
