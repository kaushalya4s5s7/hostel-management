"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { FormAlert, SelectField, focusFirstProblem, messagesOf, numberOrNull } from "./form-kit";

export interface PropertyFormValues {
  name: string;
  code: string;
  address: string;
  timezone: string;
  mode: string;
  noticeDays: string;
  billingDay: string;
  graceDays: string;
  lateFeeRupees: string;
  holdHours: string;
  checkoutRetentionDays: string;
  officePhone: string;
  emergencyPhone: string;
  officeEmail: string;
  officeHours: string;
}

/** The defaults of a new property (spec "Create a property"). */
export const NEW_PROPERTY: PropertyFormValues = {
  name: "",
  code: "",
  address: "",
  timezone: "Asia/Kolkata",
  mode: "pg",
  noticeDays: "30",
  billingDay: "1",
  graceDays: "5",
  lateFeeRupees: "0",
  holdHours: "48",
  checkoutRetentionDays: "90",
  officePhone: "",
  emergencyPhone: "",
  officeEmail: "",
  officeHours: "",
};

const MODES = [
  { value: "pg", label: "PG" },
  { value: "hostel", label: "Hostel" },
  { value: "coliving", label: "Co-living" },
];

/**
 * Create or edit a property with its policies (AC1). Money is typed in rupees. Keeps the input
 * after a failure, focuses the first error, one request per double click.
 */
export function PropertyForm({
  orgSlug,
  propertyId,
  initial,
  readOnly = false,
  submit,
}: {
  orgSlug: string;
  /** Present when editing. */
  propertyId?: string;
  initial: PropertyFormValues;
  /** An archived property can be read, not changed. */
  readOnly?: boolean;
  submit: (input: Record<string, unknown>) => Promise<Result<{ propertyId: string }>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const set = (key: keyof PropertyFormValues) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || readOnly) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        ...(propertyId ? { propertyId } : {}),
        name: values.name,
        code: values.code,
        address: values.address,
        timezone: values.timezone,
        mode: values.mode,
        noticeDays: numberOrNull(values.noticeDays),
        billingDay: numberOrNull(values.billingDay),
        graceDays: numberOrNull(values.graceDays),
        lateFeeRupees: numberOrNull(values.lateFeeRupees),
        holdHours: numberOrNull(values.holdHours),
        checkoutRetentionDays: numberOrNull(values.checkoutRetentionDays),
        officePhone: values.officePhone,
        emergencyPhone: values.emergencyPhone,
        officeEmail: values.officeEmail,
        officeHours: values.officeHours,
      });
      if (result.ok) {
        setErrors({});
        toast({ title: propertyId ? "Property saved." : `${values.name.trim()} is added.` });
        if (propertyId) router.refresh();
        else router.push(`/o/${orgSlug}/properties`);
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
        <legend className="sr-only">Property</legend>
        <TextField
          label="Name"
          name="name"
          value={values.name}
          onChange={set("name")}
          error={errors.name}
          autoComplete="off"
          required
        />
        <TextField
          label="Code"
          name="code"
          value={values.code}
          onChange={set("code")}
          error={errors.code}
          hint="A short code, unique here: 2 to 12 letters, digits or hyphens."
          autoComplete="off"
          required
        />
        <TextField
          label="Address"
          name="address"
          value={values.address}
          onChange={set("address")}
          error={errors.address}
          autoComplete="off"
          required
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField
            label="Type"
            name="mode"
            value={values.mode}
            onChange={set("mode")}
            options={MODES}
            error={errors.mode}
          />
          <TextField
            label="Time zone"
            name="timezone"
            value={values.timezone}
            onChange={set("timezone")}
            error={errors.timezone}
            hint="For example Asia/Kolkata."
            autoComplete="off"
          />
        </div>
      </fieldset>

      <fieldset disabled={readOnly} className="flex flex-col gap-5">
        <legend className="font-heading text-lg font-semibold">Policies</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="Notice days"
            name="noticeDays"
            inputMode="numeric"
            value={values.noticeDays}
            onChange={set("noticeDays")}
            error={errors.noticeDays}
          />
          <TextField
            label="Billing day of the month"
            name="billingDay"
            inputMode="numeric"
            value={values.billingDay}
            onChange={set("billingDay")}
            error={errors.billingDay}
            hint="1 to 28."
          />
          <TextField
            label="Grace days"
            name="graceDays"
            inputMode="numeric"
            value={values.graceDays}
            onChange={set("graceDays")}
            error={errors.graceDays}
          />
          <TextField
            label="Late fee (₹)"
            name="lateFeeRupees"
            inputMode="decimal"
            value={values.lateFeeRupees}
            onChange={set("lateFeeRupees")}
            error={errors.lateFeeRupees}
          />
          <TextField
            label="Hold hours"
            name="holdHours"
            inputMode="numeric"
            value={values.holdHours}
            onChange={set("holdHours")}
            error={errors.holdHours}
          />
          <TextField
            label="Checkout retention days"
            name="checkoutRetentionDays"
            inputMode="numeric"
            value={values.checkoutRetentionDays}
            onChange={set("checkoutRetentionDays")}
            error={errors.checkoutRetentionDays}
          />
        </div>
      </fieldset>

      <fieldset disabled={readOnly} className="flex flex-col gap-5">
        <legend className="font-heading text-lg font-semibold">Office contacts</legend>
        <p className="text-sm text-muted-foreground">
          Residents see these on their portal. All are optional.
        </p>
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label="Office phone"
            name="officePhone"
            type="tel"
            value={values.officePhone}
            onChange={set("officePhone")}
            error={errors.officePhone}
            autoComplete="off"
          />
          <TextField
            label="Emergency phone"
            name="emergencyPhone"
            type="tel"
            value={values.emergencyPhone}
            onChange={set("emergencyPhone")}
            error={errors.emergencyPhone}
            autoComplete="off"
          />
          <TextField
            label="Office email"
            name="officeEmail"
            type="email"
            value={values.officeEmail}
            onChange={set("officeEmail")}
            error={errors.officeEmail}
            autoComplete="off"
          />
          <TextField
            label="Office hours"
            name="officeHours"
            value={values.officeHours}
            onChange={set("officeHours")}
            error={errors.officeHours}
            hint="For example Mon to Sat, 9 am to 6 pm. At most 120 characters."
            autoComplete="off"
          />
        </div>
      </fieldset>

      {readOnly ? null : (
        <Button type="submit" disabled={pending} aria-disabled={pending} className="self-start">
          {pending ? "Saving…" : propertyId ? "Save changes" : "Add property"}
        </Button>
      )}
    </form>
  );
}
