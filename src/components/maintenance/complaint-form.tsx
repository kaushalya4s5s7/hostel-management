"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import {
  TICKET_CATEGORIES,
  TICKET_CATEGORY_LABELS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABELS,
} from "@/lib/maintenance";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import {
  FIELD_CLASS,
  FormAlert,
  SelectField,
  focusFirstProblem,
  messagesOf,
} from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

/**
 * A resident's complaint (F12.1, F15.1): one column, 44 px controls, readable at 320 px. One
 * idempotency key per form, so a double tap creates one ticket. Keeps the input after a
 * failure, focuses the first error and disables the submit while pending. Photos are added on
 * the next page, right after the complaint exists.
 */
export function ComplaintForm({
  submit,
}: {
  submit: (input: Record<string, unknown>) => Promise<Result<{ ticketId: string }>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState({
    category: "",
    priority: "normal",
    title: "",
    description: "",
    locationNote: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const set = (name: keyof typeof values) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [name]: event.target.value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ ...values, idempotencyKey: key });
      if (result.ok) {
        setErrors({});
        toast({ title: "Complaint sent." });
        router.push(`/portal/complaints/${result.data.ticketId}`);
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <FormAlert message={errors._form} />
      <SelectField
        label="What is it about?"
        name="category"
        value={values.category}
        onChange={set("category")}
        placeholder="Choose a category"
        options={TICKET_CATEGORIES.map((c) => ({ value: c, label: TICKET_CATEGORY_LABELS[c] }))}
        error={errors.category}
      />
      <SelectField
        label="How urgent is it?"
        name="priority"
        value={values.priority}
        onChange={set("priority")}
        options={TICKET_PRIORITIES.map((p) => ({ value: p, label: TICKET_PRIORITY_LABELS[p] }))}
        hint="Emergency alerts the managers by email. For danger to life, call the emergency services."
        error={errors.priority}
      />
      <TextField
        label="Title"
        name="title"
        value={values.title}
        onChange={set("title")}
        error={errors.title}
        maxLength={120}
        autoComplete="off"
        required
      />
      <div className="flex flex-col gap-2">
        <Label htmlFor="description">What is wrong?</Label>
        <textarea
          id="description"
          name="description"
          value={values.description}
          onChange={set("description")}
          rows={5}
          maxLength={2000}
          required
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? "description-error" : undefined}
          className={`${FIELD_CLASS} h-auto py-2`}
        />
        {errors.description ? (
          <p id="description-error" className="text-sm text-destructive">
            {errors.description}
          </p>
        ) : null}
      </div>
      <TextField
        label="Where? (optional)"
        name="locationNote"
        value={values.locationNote}
        onChange={set("locationNote")}
        error={errors.locationNote}
        hint="For example: my room, or the 2nd floor bathroom."
        maxLength={200}
        autoComplete="off"
      />
      <Button type="submit" disabled={pending} className="min-h-11">
        {pending ? "Sending…" : "Send complaint"}
      </Button>
    </form>
  );
}
