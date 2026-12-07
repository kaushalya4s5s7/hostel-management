"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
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
 * Hand out a task (F14.1). The property is chosen first (the page reloads with the people who
 * can take work there); a ticket may be linked (it must be in the same property). One
 * idempotency key per form, so a double click creates one task.
 */
export function TaskForm({
  orgSlug,
  properties,
  propertyId,
  assignees,
  ticketId,
  submit,
}: {
  orgSlug: string;
  properties: readonly { id: string; name: string }[];
  propertyId: string;
  assignees: readonly { membershipId: string; name: string; role: string }[];
  ticketId: string;
  submit: (input: Record<string, unknown>) => Promise<Result<{ taskId: string }>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState({
    title: "",
    details: "",
    assigneeMembershipId: "",
    dueOn: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const set = (name: keyof typeof values) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [name]: event.target.value }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        propertyId,
        ticketId,
        ...values,
        idempotencyKey: key,
      });
      if (result.ok) {
        setErrors({});
        toast({ title: "Task created." });
        router.push(`/o/${orgSlug}/maintenance/tasks`);
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <SelectField
        label="Property"
        name="property"
        value={propertyId}
        onChange={(event) =>
          router.replace(
            `/o/${orgSlug}/maintenance/tasks/new?property=${event.target.value}${
              ticketId ? `&ticket=${ticketId}` : ""
            }`,
          )
        }
        options={properties.map((p) => ({ value: p.id, label: p.name }))}
        placeholder="Choose a property"
        error={errors.propertyId}
      />
      <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
        <FormAlert message={errors._form ?? errors.ticketId} />
        <fieldset disabled={!propertyId} className="flex flex-col gap-5">
          <legend className="sr-only">Task</legend>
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
            <Label htmlFor="details">Details (optional)</Label>
            <textarea
              id="details"
              name="details"
              value={values.details}
              onChange={set("details")}
              rows={3}
              maxLength={1000}
              aria-invalid={errors.details ? true : undefined}
              className={`${FIELD_CLASS} h-auto py-2`}
            />
            {errors.details ? <p className="text-sm text-destructive">{errors.details}</p> : null}
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectField
              label="Assign to"
              name="assigneeMembershipId"
              value={values.assigneeMembershipId}
              onChange={set("assigneeMembershipId")}
              placeholder="Choose a person"
              options={assignees.map((member) => ({
                value: member.membershipId,
                label: `${member.name} (${member.role})`,
              }))}
              error={errors.assigneeMembershipId}
            />
            <TextField
              label="Due on"
              name="dueOn"
              type="date"
              value={values.dueOn}
              onChange={set("dueOn")}
              error={errors.dueOn}
              required
            />
          </div>
          {ticketId ? (
            <p className="text-sm text-muted-foreground">This task is linked to a ticket.</p>
          ) : null}
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Creating…" : "Create task"}
            </Button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}
