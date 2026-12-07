"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import type { ReversedPayment } from "@/server/payments";
import type { Result } from "@/server/errors";
import { FIELD_CLASS, FormAlert, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

/**
 * "Reverse" on a payment (`payment.reverse`, F9.3): a reason is required. The payment and its
 * receipt stay; the invoices it paid ask for their money again. Keeps what was typed after a
 * failure and disables the button while pending.
 */
export function ReversePayment({
  orgSlug,
  paymentId,
  receiptNumber,
  reverse,
}: {
  orgSlug: string;
  paymentId: string;
  receiptNumber: string;
  reverse: (input: Record<string, unknown>) => Promise<Result<ReversedPayment>>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await reverse({ orgSlug, paymentId, reason });
      if (result.ok) {
        setOpen(false);
        setErrors({});
        toast({ title: `Payment ${receiptNumber} reversed.` });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setErrors({});
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary">Reverse</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Reverse {receiptNumber}</DialogTitle>
        <DialogDescription>
          The payment and its receipt stay on record, marked reversed. The invoices it paid ask for
          that money again.
        </DialogDescription>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
          <FormAlert message={errors._form} />
          <div className="flex flex-col gap-2">
            <Label htmlFor="reverse-reason">Reason</Label>
            <textarea
              id="reverse-reason"
              name="reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              maxLength={500}
              aria-invalid={errors.reason ? true : undefined}
              aria-describedby={errors.reason ? "reverse-reason-error" : undefined}
              className={`${FIELD_CLASS} h-auto py-2`}
            />
            {errors.reason ? (
              <p id="reverse-reason-error" className="text-sm text-destructive">
                {errors.reason}
              </p>
            ) : null}
          </div>
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Reversing…" : "Reverse payment"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
