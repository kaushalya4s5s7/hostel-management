"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { paiseFromRupees } from "@/lib/billing/charges";
import { formatPaise } from "@/lib/money";
import type { CorrectionOutcome } from "@/server/billing";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FIELD_CLASS, FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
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

type Run = (input: Record<string, unknown>) => Promise<Result<CorrectionOutcome>>;

function thresholdNote(thresholdPaise: number): string {
  return `At or above ${formatPaise(thresholdPaise)} a second approver has to confirm it.`;
}

function reportOutcome(outcome: CorrectionOutcome, done: string) {
  toast({
    title: outcome.status === "pending_approval" ? "Sent for approval." : done,
  });
}

/** The reason field shared by both dialogs: required, 500 characters. */
function Reason({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="reason">Reason</Label>
      <textarea
        id="reason"
        name="reason"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={3}
        maxLength={500}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "reason-error" : undefined}
        className={`${FIELD_CLASS} h-auto py-2`}
      />
      {error ? (
        <p id="reason-error" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * "Adjust" and "Void" on an invoice (`billing.adjust`, F7.4). Each dialog carries its own
 * idempotency key, shows the approval threshold, keeps what was typed after a failure and
 * disables the button while pending. An adjustment is a new invoice linked to this one; nothing
 * on this invoice changes.
 */
export function InvoiceActions({
  orgSlug,
  invoiceId,
  number,
  can,
  thresholdPaise,
  adjust,
  voidInvoice,
}: {
  orgSlug: string;
  invoiceId: string;
  number: string;
  can: { adjust: boolean; void: boolean };
  thresholdPaise: number;
  adjust: Run;
  voidInvoice: Run;
}) {
  const router = useRouter();
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [adjustKey, setAdjustKey] = useState(() => crypto.randomUUID());
  const [voidKey, setVoidKey] = useState(() => crypto.randomUUID());
  const [lineKind, setLineKind] = useState("rent");
  const [direction, setDirection] = useState<"credit" | "charge">("credit");
  const [rupees, setRupees] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onAdjust(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const amount = paiseFromRupees(rupees);
      const result = await adjust({
        orgSlug,
        invoiceId,
        lineKind,
        amountPaise: amount === undefined ? undefined : direction === "credit" ? -amount : amount,
        reason: adjustReason,
        idempotencyKey: adjustKey,
      });
      if (result.ok) {
        setErrors({});
        setAdjustOpen(false);
        setAdjustKey(crypto.randomUUID());
        setRupees("");
        setAdjustReason("");
        reportOutcome(result.data, "Adjustment issued.");
        router.refresh();
        return;
      }
      const messages = messagesOf(result);
      if (messages.amountPaise) messages.rupees = messages.amountPaise;
      setErrors(messages);
    });
  }

  function onVoid(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await voidInvoice({
        orgSlug,
        invoiceId,
        reason: voidReason,
        idempotencyKey: voidKey,
      });
      if (result.ok) {
        setErrors({});
        setVoidOpen(false);
        setVoidKey(crypto.randomUUID());
        setVoidReason("");
        reportOutcome(result.data, "Invoice voided.");
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  if (!can.adjust && !can.void) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {can.adjust ? (
        <Dialog
          open={adjustOpen}
          onOpenChange={(open) => {
            setAdjustOpen(open);
            if (!open) setErrors({});
          }}
        >
          <DialogTrigger asChild>
            <Button variant="secondary">Adjust</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogTitle>Adjust {number}</DialogTitle>
            <DialogDescription>
              Issues a new invoice linked to this one; this invoice stays as it was.{" "}
              {thresholdNote(thresholdPaise)}
            </DialogDescription>
            <form onSubmit={onAdjust} noValidate className="flex flex-col gap-4">
              <FormAlert message={errors._form} />
              <SelectField
                label="What to adjust"
                name="lineKind"
                value={lineKind}
                onChange={(event) => setLineKind(event.target.value)}
                options={[
                  { value: "rent", label: "Rent" },
                  { value: "fee", label: "Fee" },
                  { value: "extra", label: "Extra" },
                ]}
                error={errors.lineKind}
              />
              <SelectField
                label="Direction"
                name="direction"
                value={direction}
                onChange={(event) => setDirection(event.target.value as "credit" | "charge")}
                options={[
                  { value: "credit", label: "Take off (credit)" },
                  { value: "charge", label: "Add (charge)" },
                ]}
              />
              <TextField
                label="Amount (₹)"
                name="rupees"
                inputMode="decimal"
                value={rupees}
                onChange={(event) => setRupees(event.target.value)}
                error={errors.rupees}
                autoComplete="off"
              />
              <Reason value={adjustReason} onChange={setAdjustReason} error={errors.reason} />
              <div className="flex justify-end gap-2">
                <DialogClose asChild>
                  <Button type="button" variant="secondary">
                    Cancel
                  </Button>
                </DialogClose>
                <Button type="submit" disabled={pending}>
                  {pending ? "Saving…" : "Adjust"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
      {can.void ? (
        <Dialog
          open={voidOpen}
          onOpenChange={(open) => {
            setVoidOpen(open);
            if (!open) setErrors({});
          }}
        >
          <DialogTrigger asChild>
            <Button variant="destructive">Void</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogTitle>Void {number}</DialogTitle>
            <DialogDescription>
              The invoice is marked void and its ledger entry is reversed. The next run issues a new
              invoice for that period. {thresholdNote(thresholdPaise)}
            </DialogDescription>
            <form onSubmit={onVoid} noValidate className="flex flex-col gap-4">
              <FormAlert message={errors._form} />
              <Reason value={voidReason} onChange={setVoidReason} error={errors.reason} />
              <div className="flex justify-end gap-2">
                <DialogClose asChild>
                  <Button type="button" variant="secondary">
                    Cancel
                  </Button>
                </DialogClose>
                <Button type="submit" variant="destructive" disabled={pending}>
                  {pending ? "Voiding…" : "Void invoice"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
