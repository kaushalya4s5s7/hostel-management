"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { defaultBedCodes } from "@/lib/bed-codes";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import {
  FIELD_CLASS,
  FormAlert,
  INLINE_SUBMIT_CLASS,
  SelectField,
  focusFirstProblem,
  messagesOf,
  numberOrNull,
  splitList,
} from "./form-kit";

type Submit<T> = (input: Record<string, unknown>) => Promise<Result<T>>;

/** Shared submit plumbing: one request at a time, errors per field, refresh on success. */
function useSubmit<T>(
  formRef: React.RefObject<HTMLFormElement | null>,
  onDone: (data: T) => void,
  message: string,
) {
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  function run(call: () => Promise<Result<T>>) {
    if (pending) return;
    startTransition(async () => {
      const result = await call();
      if (result.ok) {
        setErrors({});
        onDone(result.data);
        toast({ title: message });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }
  return { errors, pending, run };
}

/** Add a room type, or change one: name, capacity and amenity tags. */
export function RoomTypeForm({
  orgSlug,
  propertyId,
  roomType,
  maxCapacity,
  readOnly,
  submit,
}: {
  orgSlug: string;
  propertyId: string;
  roomType?: { id: string; name: string; capacity: number; amenities: string[] };
  maxCapacity: number;
  readOnly: boolean;
  submit: Submit<{ roomTypeId: string }>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState(roomType?.name ?? "");
  const [capacity, setCapacity] = useState(roomType ? String(roomType.capacity) : "");
  const [amenities, setAmenities] = useState(roomType?.amenities.join(", ") ?? "");
  const { errors, pending, run } = useSubmit(
    formRef,
    () => {
      if (!roomType) {
        setName("");
        setCapacity("");
        setAmenities("");
      }
    },
    roomType ? "Room type saved." : "Room type added.",
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly) return;
    run(() =>
      submit({
        orgSlug,
        propertyId,
        ...(roomType ? { roomTypeId: roomType.id } : {}),
        name,
        capacity: numberOrNull(capacity),
        amenities: splitList(amenities),
      }),
    );
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <FormAlert message={errors._form} />
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_3fr_auto] sm:items-start">
        <TextField
          label="Name"
          placeholder="e.g. Double sharing"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          disabled={readOnly}
          autoComplete="off"
        />
        <TextField
          label="Capacity"
          placeholder="e.g. 2"
          inputMode="numeric"
          value={capacity}
          onChange={(e) => setCapacity(e.target.value)}
          error={errors.capacity}
          hint={`1 to ${maxCapacity} beds.`}
          disabled={readOnly}
        />
        <TextField
          label="Amenities"
          placeholder="AC, attached bath"
          value={amenities}
          onChange={(e) => setAmenities(e.target.value)}
          error={errors.amenities}
          hint="Separated by commas."
          disabled={readOnly}
          autoComplete="off"
        />
        {readOnly ? null : (
          <Button
            type="submit"
            variant="outline"
            disabled={pending}
            aria-disabled={pending}
            className={INLINE_SUBMIT_CLASS}
          >
            {roomType ? "Save" : "Add room type"}
          </Button>
        )}
      </div>
    </form>
  );
}

/** A new rate card for a room type: rent and deposit in rupees from a date. */
export function RateForm({
  orgSlug,
  propertyId,
  roomTypeId,
  roomTypeName,
  today,
  submit,
}: {
  orgSlug: string;
  propertyId: string;
  roomTypeId: string;
  roomTypeName: string;
  /** The property's date today, the form's starting date. */
  today: string;
  submit: Submit<{ rateCardId: string }>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [monthly, setMonthly] = useState("");
  const [deposit, setDeposit] = useState("");
  const [from, setFrom] = useState(today);
  const { errors, pending, run } = useSubmit(
    formRef,
    () => {
      setMonthly("");
      setDeposit("");
    },
    "Rate added.",
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(() =>
      submit({
        orgSlug,
        propertyId,
        roomTypeId,
        monthlyRupees: numberOrNull(monthly),
        depositRupees: numberOrNull(deposit),
        effectiveFrom: from,
      }),
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      noValidate
      aria-label={`New rate for ${roomTypeName}`}
      className="flex flex-col gap-3"
    >
      <FormAlert message={errors._form} />
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-start">
        <TextField
          label="Monthly rent (₹)"
          placeholder="e.g. 9000"
          inputMode="decimal"
          value={monthly}
          onChange={(e) => setMonthly(e.target.value)}
          error={errors.monthlyRupees}
        />
        <TextField
          label="Deposit (₹)"
          placeholder="e.g. 18000"
          inputMode="decimal"
          value={deposit}
          onChange={(e) => setDeposit(e.target.value)}
          error={errors.depositRupees}
        />
        <TextField
          label="Effective from"
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          error={errors.effectiveFrom}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={pending}
          aria-disabled={pending}
          className={INLINE_SUBMIT_CLASS}
        >
          Add rate
        </Button>
      </div>
    </form>
  );
}

interface Option {
  id: string;
  label: string;
}

/**
 * Create a room with its beds in one step (AC6): the bed codes are prefilled from the room
 * number and type (`<number>-A`, …) and stay editable. Beds beyond the type's capacity show the
 * overflow and need a confirmation.
 */
export function CreateRoomForm({
  orgSlug,
  propertyId,
  roomTypes,
  blocks,
  floors,
  submit,
}: {
  orgSlug: string;
  propertyId: string;
  roomTypes: readonly (Option & { capacity: number })[];
  blocks: readonly Option[];
  floors: readonly Option[];
  submit: Submit<{ roomId: string }>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const checkId = useId();
  const [number, setNumber] = useState("");
  const [typeId, setTypeId] = useState(roomTypes[0]?.id ?? "");
  const [blockId, setBlockId] = useState("");
  const [floorId, setFloorId] = useState("");
  const [accessible, setAccessible] = useState(false);
  const [codes, setCodes] = useState("");
  const [edited, setEdited] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const type = roomTypes.find((t) => t.id === typeId);
  const suggestion = type && number.trim() ? defaultBedCodes(number.trim(), type.capacity) : [];
  const shownCodes = edited ? codes : suggestion.join(", ");
  const { errors, pending, run } = useSubmit(
    formRef,
    () => {
      setNumber("");
      setCodes("");
      setEdited(false);
      setConfirm(false);
    },
    "Room added.",
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(() =>
      submit({
        orgSlug,
        propertyId,
        number,
        roomTypeId: typeId,
        blockId: blockId || null,
        floorId: floorId || null,
        accessible,
        bedCodes: splitList(shownCodes),
        confirmOverCapacity: confirm,
      }),
    );
  }

  if (roomTypes.length === 0) {
    return <p className="text-sm text-muted-foreground">Add a room type before adding rooms.</p>;
  }
  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      noValidate
      aria-label="Add a room"
      className="flex max-w-2xl flex-col gap-4"
    >
      <FormAlert message={errors._form} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Room number"
          value={number}
          onChange={(e) => setNumber(e.target.value)}
          error={errors.number}
          autoComplete="off"
        />
        <SelectField
          label="Room type"
          value={typeId}
          onChange={(e) => setTypeId(e.target.value)}
          options={roomTypes.map((t) => ({
            value: t.id,
            label: `${t.label} (${t.capacity} beds)`,
          }))}
          error={errors.roomTypeId}
        />
        {blocks.length > 0 ? (
          <SelectField
            label="Block"
            value={blockId}
            onChange={(e) => setBlockId(e.target.value)}
            options={[
              { value: "", label: "None" },
              ...blocks.map((b) => ({ value: b.id, label: b.label })),
            ]}
          />
        ) : null}
        {floors.length > 0 ? (
          <SelectField
            label="Floor"
            value={floorId}
            onChange={(e) => setFloorId(e.target.value)}
            options={[
              { value: "", label: "None" },
              ...floors.map((f) => ({ value: f.id, label: f.label })),
            ]}
          />
        ) : null}
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={accessible}
          onChange={(e) => setAccessible(e.target.checked)}
          className="size-5"
        />
        Accessible room
      </label>
      <TextField
        label="Bed codes"
        value={shownCodes}
        onChange={(e) => {
          setEdited(true);
          setCodes(e.target.value);
        }}
        error={errors.bedCodes}
        hint="Separated by commas. Each code is unique in the property."
        autoComplete="off"
      />
      {errors.confirmOverCapacity ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={checkId} className="flex min-h-11 items-center gap-3 text-sm">
            <input
              id={checkId}
              type="checkbox"
              checked={confirm}
              onChange={(e) => setConfirm(e.target.checked)}
              aria-invalid="true"
              className="size-5"
            />
            Add them anyway
          </label>
          <p className="text-sm text-destructive">{errors.confirmOverCapacity}</p>
        </div>
      ) : null}
      <Button type="submit" disabled={pending} aria-disabled={pending} className="self-start">
        {pending ? "Adding…" : "Add room"}
      </Button>
    </form>
  );
}

/** Add beds to an existing room; the next free codes are prefilled. */
export function AddBedsForm({
  orgSlug,
  propertyId,
  room,
  submit,
}: {
  orgSlug: string;
  propertyId: string;
  room: { id: string; number: string; bedCodes: string[]; capacity: number };
  submit: Submit<{ bedIds: string[] }>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const checkId = useId();
  const next = defaultBedCodes(room.number, 1, room.bedCodes).join(", ");
  const [codes, setCodes] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const shown = codes ?? next;
  const { errors, pending, run } = useSubmit(
    formRef,
    () => {
      setCodes(null);
      setConfirm(false);
    },
    "Beds added.",
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(() =>
      submit({
        orgSlug,
        propertyId,
        roomId: room.id,
        bedCodes: splitList(shown),
        confirmOverCapacity: confirm,
      }),
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      noValidate
      aria-label={`Add beds to room ${room.number}`}
      className="flex flex-col gap-2"
    >
      <FormAlert message={errors._form} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-44 flex-1">
          <TextField
            label={`Add beds to room ${room.number}`}
            value={shown}
            onChange={(e) => setCodes(e.target.value)}
            error={errors.bedCodes}
            autoComplete="off"
          />
        </div>
        <Button type="submit" variant="outline" disabled={pending} aria-disabled={pending}>
          Add beds
        </Button>
      </div>
      {errors.confirmOverCapacity ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={checkId} className="flex min-h-11 items-center gap-3 text-sm">
            <input
              id={checkId}
              type="checkbox"
              checked={confirm}
              onChange={(e) => setConfirm(e.target.checked)}
              aria-invalid="true"
              className="size-5"
            />
            Add them anyway
          </label>
          <p className="text-sm text-destructive">{errors.confirmOverCapacity}</p>
        </div>
      ) : null}
    </form>
  );
}

/** Archive a bed with a reason; it leaves counts and the board but keeps its row. */
export function ArchiveBed({
  orgSlug,
  bed,
  submit,
}: {
  orgSlug: string;
  bed: { id: string; code: string };
  submit: Submit<{ bedId: string }>;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<{ field?: string; form?: string }>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!reason.trim()) {
      setError({ field: "Give a reason." });
      document.getElementById(`${id}-reason`)?.focus();
      return;
    }
    startTransition(async () => {
      const result = await submit({ orgSlug, bedId: bed.id, reason });
      if (result.ok) {
        setOpen(false);
        toast({ title: `Bed ${bed.code} is archived.` });
        router.refresh();
        return;
      }
      const field = result.error.fieldErrors?.reason?.[0];
      setError(field ? { field } : { form: result.error.message });
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setReason("");
          setError({});
        }
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" aria-label={`Archive bed ${bed.code}`}>
          Archive
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Archive bed {bed.code}?</DialogTitle>
        <DialogDescription>
          It leaves the counts and the board. The bed and its history are kept.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={error.form} />
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <textarea
              id={`${id}-reason`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              rows={3}
              aria-invalid={error.field ? true : undefined}
              className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
            />
            {error.field ? <p className="text-sm text-destructive">{error.field}</p> : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="destructive" disabled={pending} aria-disabled={pending}>
              {pending ? "Archiving…" : "Archive bed"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
