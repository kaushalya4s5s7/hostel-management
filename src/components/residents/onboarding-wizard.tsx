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
import { UploadControl, type UploadTicketView } from "./upload-control";

export interface WizardValues {
  phone: string;
  emergencyName: string;
  emergencyPhone: string;
  emergencyRelation: string;
  idDocType: string;
  idNumber: string;
}

/** The house rules every resident accepts in step 3 (a property's own rules come with feature 4). */
export const HOUSE_RULES = [
  "Keep noise low after 10 pm and respect your neighbours' sleep and study time.",
  "Visitors are welcome in common areas only, and must leave by 9 pm.",
  "Look after the room and its furniture. Damage beyond normal wear is charged.",
  "Pay rent and dues by the due date shown on your invoice.",
  "Give the notice period in your agreement before you move out.",
];

const STEP_TITLES = ["Your details", "Your documents", "House rules"] as const;

/**
 * The three-step onboarding wizard (F4.3). Each "Next" saves that step on the server, so closing
 * the tab and coming back resumes at the first unfinished step (`startStep`) with the earlier
 * answers. Errors are shown next to their field; one request per double click.
 */
export function OnboardingWizard({
  residentId,
  startStep,
  initial,
  uploaded,
  maxBytes,
  actions,
}: {
  residentId: string;
  startStep: number;
  initial: WizardValues;
  uploaded: { id_proof: boolean; agreement: boolean };
  maxBytes: number;
  actions: {
    save: (input: Record<string, unknown>) => Promise<Result<unknown>>;
    request: (input: Record<string, unknown>) => Promise<Result<UploadTicketView>>;
    confirm: (input: Record<string, unknown>) => Promise<Result<{ documentId: string }>>;
  };
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [step, setStep] = useState(Math.min(Math.max(startStep, 1), 3));
  const [values, setValues] = useState(initial);
  const [accepted, setAccepted] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const set = (key: keyof WizardValues) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const body =
      step === 1
        ? {
            step,
            phone: values.phone,
            emergencyName: values.emergencyName,
            emergencyPhone: values.emergencyPhone,
            emergencyRelation: values.emergencyRelation,
          }
        : step === 2
          ? { step, idDocType: values.idDocType, idNumber: values.idNumber }
          : { step, rulesAccepted: accepted ? true : undefined };
    startTransition(async () => {
      const result = await actions.save({ residentId, ...body });
      if (result.ok) {
        setErrors({});
        if (step === 3) router.refresh();
        else setStep(step + 1);
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <ol className="flex gap-2 text-sm" aria-label="Steps">
        {STEP_TITLES.map((title, index) => (
          <li
            key={title}
            aria-current={step === index + 1 ? "step" : undefined}
            className={step === index + 1 ? "font-semibold" : "text-muted-foreground"}
          >
            {index + 1}. {title}
            {index < 2 ? <span aria-hidden="true"> ›</span> : null}
          </li>
        ))}
      </ol>
      <FormAlert message={errors._form} />

      {step === 1 ? (
        <fieldset className="flex flex-col gap-5">
          <legend className="font-heading text-xl font-semibold">Confirm your details</legend>
          <TextField
            label="Phone"
            name="phone"
            type="tel"
            value={values.phone}
            onChange={set("phone")}
            error={errors.phone}
            autoComplete="tel"
            required
          />
          <TextField
            label="Emergency contact name"
            name="emergencyName"
            value={values.emergencyName}
            onChange={set("emergencyName")}
            error={errors.emergencyName}
            autoComplete="off"
          />
          <TextField
            label="Emergency contact phone"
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
        </fieldset>
      ) : null}

      {step === 2 ? (
        <fieldset className="flex flex-col gap-5">
          <legend className="font-heading text-xl font-semibold">Upload your documents</legend>
          {errors.documents ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.documents}
            </p>
          ) : null}
          <UploadControl
            label={uploaded.id_proof ? "ID proof (uploaded; choose to replace)" : "ID proof"}
            kind="id_proof"
            residentId={residentId}
            maxBytes={maxBytes}
            request={actions.request}
            confirm={actions.confirm}
            onUploaded={() => router.refresh()}
          />
          <UploadControl
            label={
              uploaded.agreement ? "Agreement (uploaded; choose to replace)" : "Signed agreement"
            }
            kind="agreement"
            residentId={residentId}
            maxBytes={maxBytes}
            request={actions.request}
            confirm={actions.confirm}
            onUploaded={() => router.refresh()}
          />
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
            hint="Only the last 4 characters are kept."
            autoComplete="off"
          />
        </fieldset>
      ) : null}

      {step === 3 ? (
        <fieldset className="flex flex-col gap-4">
          <legend className="font-heading text-xl font-semibold">House rules</legend>
          <ul className="list-disc pl-5 text-sm">
            {HOUSE_RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
              aria-invalid={errors.rulesAccepted ? true : undefined}
              className="size-5"
            />
            I have read and accept the house rules.
          </label>
          {errors.rulesAccepted ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.rulesAccepted}
            </p>
          ) : null}
        </fieldset>
      ) : null}

      <div className="flex gap-3">
        {step > 1 ? (
          <Button type="button" variant="ghost" onClick={() => setStep(step - 1)}>
            Back
          </Button>
        ) : null}
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : step === 3 ? "Submit" : "Next"}
        </Button>
      </div>
    </form>
  );
}
