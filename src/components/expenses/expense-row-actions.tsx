"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import type { Result } from "@/server/errors";
import { FIELD_CLASS, FormAlert, messagesOf } from "@/components/inventory/form-kit";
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
import { RECEIPT_ACCEPT, uploadReceipt, type ReceiptActions } from "./upload";

/**
 * What `expense.manage` may do to one row of the list: add the receipt (when there is none) and
 * void the expense with a reason. The void dialog keeps its idempotency-free single submit
 * (voiding twice is refused by the service) and disables the button while pending.
 */
export function ExpenseRowActions({
  orgSlug,
  expenseId,
  label,
  canAddReceipt,
  maxBytes,
  receipt,
  voidExpense,
}: {
  orgSlug: string;
  expenseId: string;
  /** What the dialog calls the expense ("Bright Power Co, 5 Jan"). */
  label: string;
  canAddReceipt: boolean;
  maxBytes: number;
  receipt: ReceiptActions;
  voidExpense: (input: Record<string, unknown>) => Promise<Result<{ expenseId: string }>>;
}) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  async function send(file: File) {
    setBusy(true);
    setUploadError(null);
    const failure = await uploadReceipt(file, expenseId, orgSlug, maxBytes, receipt);
    setBusy(false);
    if (input.current) input.current.value = "";
    if (failure) return setUploadError(failure);
    toast({ title: "Receipt attached." });
    router.refresh();
  }

  function onVoid(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await voidExpense({ orgSlug, expenseId, reason });
      if (result.ok) {
        setOpen(false);
        setReason("");
        setErrors({});
        toast({ title: "Expense voided." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {canAddReceipt ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor={id} className="text-[13px] font-normal text-muted-foreground">
            Add receipt<span className="sr-only"> for {label}</span>
          </Label>
          <input
            ref={input}
            id={id}
            type="file"
            accept={RECEIPT_ACCEPT}
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void send(file);
            }}
            aria-describedby={uploadError ? `${id}-error` : undefined}
            className="block min-h-11 w-full max-w-56 text-sm file:mr-2 file:min-h-11 file:rounded-lg file:border-0 file:bg-secondary file:px-3 file:text-sm file:font-medium"
          />
          {busy ? <p className="text-sm text-muted-foreground">Uploading…</p> : null}
          {uploadError ? (
            <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
              {uploadError}
            </p>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setErrors({});
        }}
      >
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm">
            Void<span className="sr-only"> {label}</span>
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Void this expense</DialogTitle>
          <DialogDescription>
            {label}. A void expense stays in the records with your reason but is left out of totals.
            It cannot be edited: record a new expense to correct it.
          </DialogDescription>
          <form onSubmit={onVoid} noValidate className="flex flex-col gap-4">
            <FormAlert message={errors._form} />
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-reason`}>Reason</Label>
              <textarea
                id={`${id}-reason`}
                name="reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                maxLength={500}
                aria-invalid={errors.reason ? true : undefined}
                aria-describedby={errors.reason ? `${id}-reason-error` : undefined}
                className={`${FIELD_CLASS} h-auto py-2`}
              />
              {errors.reason ? (
                <p id={`${id}-reason-error`} className="text-sm text-destructive">
                  {errors.reason}
                </p>
              ) : null}
            </div>
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="secondary">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? "Voiding…" : "Void expense"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
