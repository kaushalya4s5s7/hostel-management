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

export interface PropertyOption {
  id: string;
  name: string;
}
export interface RoomOption {
  id: string;
  number: string;
  beds: { id: string; code: string }[];
}

/**
 * Raise a ticket (F12.1). The property is chosen first (the page reloads with its rooms), then
 * room and bed are optional. One idempotency key per form, so a double click or a retry after a
 * dropped connection creates one ticket. Keeps the input after a failure, focuses the first
 * error and disables the submit while pending.
 */
export function TicketForm({
  orgSlug,
  properties,
  propertyId,
  rooms,
  submit,
}: {
  orgSlug: string;
  properties: readonly PropertyOption[];
  propertyId: string;
  rooms: readonly RoomOption[];
  submit: (input: Record<string, unknown>) => Promise<Result<{ ticketId: string }>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState({
    roomId: "",
    bedId: "",
    category: "",
    priority: "normal",
    title: "",
    description: "",
    locationNote: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const set = (name: keyof typeof values) => (event: { target: { value: string } }) =>
    setValues((current) => ({
      ...current,
      [name]: event.target.value,
      ...(name === "roomId" ? { bedId: "" } : {}),
    }));
  const beds = rooms.find((room) => room.id === values.roomId)?.beds ?? [];

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ orgSlug, propertyId, ...values, idempotencyKey: key });
      if (result.ok) {
        setErrors({});
        toast({ title: "Ticket raised." });
        router.push(`/o/${orgSlug}/maintenance/${result.data.ticketId}`);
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
          router.replace(`/o/${orgSlug}/maintenance/new?property=${event.target.value}`)
        }
        options={properties.map((p) => ({ value: p.id, label: p.name }))}
        placeholder="Choose a property"
        error={errors.propertyId}
      />
      <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
        <FormAlert message={errors._form} />
        <fieldset disabled={!propertyId} className="flex flex-col gap-5">
          <legend className="sr-only">Ticket</legend>
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectField
              label="Room (optional)"
              name="roomId"
              value={values.roomId}
              onChange={set("roomId")}
              options={[
                { value: "", label: "Not in a room" },
                ...rooms.map((room) => ({ value: room.id, label: room.number })),
              ]}
              error={errors.roomId}
            />
            <SelectField
              label="Bed (optional)"
              name="bedId"
              value={values.bedId}
              onChange={set("bedId")}
              disabled={beds.length === 0}
              options={[
                { value: "", label: "No particular bed" },
                ...beds.map((bed) => ({ value: bed.id, label: bed.code })),
              ]}
              error={errors.bedId}
            />
          </div>
          <TextField
            label="Where (optional)"
            name="locationNote"
            value={values.locationNote}
            onChange={set("locationNote")}
            error={errors.locationNote}
            hint="For example: 2nd floor common bathroom."
            maxLength={200}
            autoComplete="off"
          />
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectField
              label="Category"
              name="category"
              value={values.category}
              onChange={set("category")}
              placeholder="Choose a category"
              options={TICKET_CATEGORIES.map((c) => ({
                value: c,
                label: TICKET_CATEGORY_LABELS[c],
              }))}
              error={errors.category}
            />
            <SelectField
              label="Priority"
              name="priority"
              value={values.priority}
              onChange={set("priority")}
              options={TICKET_PRIORITIES.map((p) => ({
                value: p,
                label: TICKET_PRIORITY_LABELS[p],
              }))}
              hint="An emergency emails the property's managers at once."
              error={errors.priority}
            />
          </div>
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
            <Label htmlFor="description">Description</Label>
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
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Raising…" : "Raise ticket"}
            </Button>
          </div>
        </fieldset>
      </form>
    </div>
  );
}
