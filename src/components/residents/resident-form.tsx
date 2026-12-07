"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { ID_DOC_TYPE_LABELS, ID_DOC_TYPES } from "@/lib/residents";
import Link from "next/link";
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

export interface DuplicateView {
  id: string;
  fullName: string;
  maskedPhone: string;
  status: string;
}

/** A normal result, or the duplicate review of `createResident` (F4.4). */
export type SubmitResult =
  | Result<{ residentId: string }>
  | {
      ok: false;
      error: { code: "POSSIBLE_DUPLICATE"; message: string; candidates: DuplicateView[] };
    };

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
  submit: (input: Record<string, unknown>) => Promise<SubmitResult>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [duplicates, setDuplicates] = useState<DuplicateView[]>([]);
  const [pending, startTransition] = useTransition();
  const set = (key: keyof ResidentFormValues) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));

  function onSubmit(event: FormEvent<HTMLFormElement>, confirmDuplicate = false) {
    event.preventDefault();
    if (pending || readOnly) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        ...(residentId ? { residentId } : {}),
        ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
        ...values,
      });
      if (result.ok) {
        setErrors({});
        toast({ title: residentId ? "Resident saved." : `${values.fullName.trim()} is added.` });
        if (residentId) router.refresh();
        else router.push(`/o/${orgSlug}/residents/${result.data.residentId}`);
        return;
      }
      if (result.error.code === "POSSIBLE_DUPLICATE" && "candidates" in result.error) {
        setErrors({});
        setDuplicates(result.error.candidates);
        return;
      }
      setDuplicates([]);
      setErrors(messagesOf(result as Extract<Result<unknown>, { ok: false }>));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form
      ref={formRef}
      onSubmit={(event) => onSubmit(event)}
      noValidate
      className="flex max-w-2xl flex-col gap-6"
    >
      <FormAlert message={errors._form} />
      {duplicates.length > 0 ? (
        <section
          role="alert"
          aria-labelledby="duplicates-title"
          className="rounded-2xl border border-destructive/40 bg-card p-4"
        >
          <h2 id="duplicates-title" className="font-medium">
            This may be someone already registered
          </h2>
          <ul className="mt-2 flex flex-col gap-1 text-sm">
            {duplicates.map((candidate) => (
              <li key={candidate.id}>
                <Link
                  href={`/o/${orgSlug}/residents/${candidate.id}`}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {candidate.fullName}
                </Link>{" "}
                <span className="text-muted-foreground">
                  · {candidate.maskedPhone} · {candidate.status}
                </span>
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            className="mt-3"
            onClick={(event) => onSubmit(event as unknown as FormEvent<HTMLFormElement>, true)}
          >
            Create anyway
          </Button>
        </section>
      ) : null}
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
