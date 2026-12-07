"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FormAlert, focusFirstProblem, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

export interface OwnProfileValues {
  phone: string;
  emergencyName: string;
  emergencyPhone: string;
  emergencyRelation: string;
}

/** The few fields a resident may change themselves: phone and emergency contact (not email). */
export function OwnProfileForm({
  residentId,
  initial,
  submit,
}: {
  residentId: string;
  initial: OwnProfileValues;
  submit: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const set = (key: keyof OwnProfileValues) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ residentId, ...values });
      if (result.ok) {
        setErrors({});
        toast({ title: "Profile saved." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-5">
      <FormAlert message={errors._form} />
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
      <Button type="submit" disabled={pending} aria-disabled={pending} className="self-start">
        {pending ? "Saving…" : "Save changes"}
      </Button>
    </form>
  );
}
