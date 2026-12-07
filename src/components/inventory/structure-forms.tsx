"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { FormAlert, focusFirstProblem, messagesOf, numberOrNull } from "./form-kit";

type BlockSubmit = (input: {
  orgSlug: string;
  propertyId: string;
  blockId?: string;
  name: string;
}) => Promise<Result<{ blockId: string }>>;
type FloorSubmit = (input: {
  orgSlug: string;
  propertyId: string;
  floorId?: string;
  label: string;
  level: number | null;
}) => Promise<Result<{ floorId: string }>>;

/** One block: add (no `block`) or rename. */
export function BlockForm({
  orgSlug,
  propertyId,
  block,
  readOnly,
  submit,
}: {
  orgSlug: string;
  propertyId: string;
  block?: { id: string; name: string };
  readOnly: boolean;
  submit: BlockSubmit;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState(block?.name ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || readOnly) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        propertyId,
        ...(block ? { blockId: block.id } : {}),
        name,
      });
      if (result.ok) {
        setErrors({});
        if (!block) setName("");
        toast({ title: block ? "Block renamed." : "Block added." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-2">
      <FormAlert message={errors._form} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1">
          <TextField
            label={block ? `Name of block ${block.name}` : "New block"}
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={errors.name}
            disabled={readOnly}
            autoComplete="off"
          />
        </div>
        {readOnly ? null : (
          <Button type="submit" variant="outline" disabled={pending} aria-disabled={pending}>
            {block ? "Rename" : "Add block"}
          </Button>
        )}
      </div>
    </form>
  );
}

/** One floor: add (no `floor`) or change its label and level. */
export function FloorForm({
  orgSlug,
  propertyId,
  floor,
  readOnly,
  submit,
}: {
  orgSlug: string;
  propertyId: string;
  floor?: { id: string; label: string; level: number };
  readOnly: boolean;
  submit: FloorSubmit;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [label, setLabel] = useState(floor?.label ?? "");
  const [level, setLevel] = useState(floor ? String(floor.level) : "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || readOnly) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        propertyId,
        ...(floor ? { floorId: floor.id } : {}),
        label,
        level: numberOrNull(level),
      });
      if (result.ok) {
        setErrors({});
        if (!floor) {
          setLabel("");
          setLevel("");
        }
        toast({ title: floor ? "Floor saved." : "Floor added." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-2">
      <FormAlert message={errors._form} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1">
          <TextField
            label={floor ? `Label of floor ${floor.label}` : "New floor label"}
            name="label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            error={errors.label}
            disabled={readOnly}
            autoComplete="off"
          />
        </div>
        <div className="w-28">
          <TextField
            label={floor ? `Level of ${floor.label}` : "Level"}
            name="level"
            inputMode="numeric"
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            error={errors.level}
            disabled={readOnly}
          />
        </div>
        {readOnly ? null : (
          <Button type="submit" variant="outline" disabled={pending} aria-disabled={pending}>
            {floor ? "Save" : "Add floor"}
          </Button>
        )}
      </div>
    </form>
  );
}
