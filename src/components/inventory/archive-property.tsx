"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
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
import { FIELD_CLASS } from "./form-kit";

/**
 * "Archive property": a confirmation with a required reason (AC5). The property stays in the
 * list under "Show archived", read-only, with all its history.
 */
export function ArchiveProperty({
  orgSlug,
  propertyId,
  propertyName,
  submit,
}: {
  orgSlug: string;
  propertyId: string;
  propertyName: string;
  submit: (input: {
    orgSlug: string;
    propertyId: string;
    reason: string;
  }) => Promise<Result<{ propertyId: string }>>;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<{ field?: string; form?: string }>({});
  const [pending, startTransition] = useTransition();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setReason("");
      setError({});
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!reason.trim()) {
      setError({ field: "Give a reason." });
      document.getElementById(`${id}-reason`)?.focus();
      return;
    }
    startTransition(async () => {
      const result = await submit({ orgSlug, propertyId, reason });
      if (result.ok) {
        setOpen(false);
        toast({ title: `${propertyName} is archived.` });
        router.push(`/o/${orgSlug}/properties`);
        router.refresh();
        return;
      }
      const field = result.error.fieldErrors?.reason?.[0];
      if (field) {
        setError({ field });
        document.getElementById(`${id}-reason`)?.focus();
      } else setError({ form: result.error.message });
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="destructive">
          Archive property
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Archive {propertyName}?</DialogTitle>
        <DialogDescription>
          It becomes read-only and leaves the property list. Nothing is deleted: every room, bed and
          record stays for history. This can&apos;t be undone here.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          {error.form ? (
            <p role="alert" className="text-sm text-destructive">
              {error.form}
            </p>
          ) : null}
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <textarea
              id={`${id}-reason`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              rows={3}
              required
              aria-invalid={error.field ? true : undefined}
              aria-describedby={error.field ? `${id}-reason-error` : undefined}
              className={`min-h-20 py-2 ${FIELD_CLASS} h-auto`}
            />
            {error.field ? (
              <p id={`${id}-reason-error`} className="text-sm text-destructive">
                {error.field}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="destructive" disabled={pending} aria-disabled={pending}>
              {pending ? "Archiving…" : "Archive property"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
