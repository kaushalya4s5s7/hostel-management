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
import { FIELD_CLASS, FormAlert } from "@/components/inventory/form-kit";

/** Cancel a hold or an expected arrival with a required reason (F6.2); the bed is free at once. */
export function CancelAllocation({
  orgSlug,
  stayId,
  what,
  submit,
}: {
  orgSlug: string;
  stayId: string;
  what: "hold" | "arrival";
  submit: (input: Record<string, unknown>) => Promise<Result<{ stayId: string }>>;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<{ reason?: string; form?: string }>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({ orgSlug, stayId, reason });
      if (result.ok) {
        setOpen(false);
        toast({ title: what === "hold" ? "Hold cancelled." : "Arrival cancelled." });
        router.refresh();
        return;
      }
      const fieldReason = result.error.fieldErrors?.reason?.[0];
      if (fieldReason) {
        setError({ reason: fieldReason });
        document.getElementById(`${id}-reason`)?.focus();
      } else setError({ form: result.error.message });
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
        <Button type="button" variant="outline">
          {what === "hold" ? "Cancel hold" : "Cancel arrival"}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{what === "hold" ? "Cancel this hold" : "Cancel this arrival"}</DialogTitle>
        <DialogDescription>
          The bed becomes free at once. The record and your reason stay in the resident&apos;s
          history.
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
              required
              aria-invalid={error.reason ? true : undefined}
              aria-describedby={error.reason ? `${id}-reason-error` : undefined}
              className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
            />
            {error.reason ? (
              <p id={`${id}-reason-error`} className="text-sm text-destructive">
                {error.reason}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Keep it
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-disabled={pending}>
              {pending ? "Cancelling…" : "Cancel it"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
