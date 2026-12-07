"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { formatPaise, paiseToRupees } from "@/lib/money";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import {
  FormAlert,
  SelectField,
  focusFirstProblem,
  messagesOf,
} from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

const METHODS = [
  { value: "cash", label: "Cash" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "upi", label: "UPI" },
];

/**
 * "Record refund" (F10 AC): the amount is prefilled with the refundable balance (a refund is for
 * exactly that, D7), how it was paid, a reference and the date. One idempotency key per form, so
 * a double click records once.
 */
export function RecordRefund({
  orgSlug,
  settlementId,
  refundablePaise,
  today,
  submit,
}: {
  orgSlug: string;
  settlementId: string;
  refundablePaise: number;
  today: string;
  submit: (input: Record<string, unknown>) => Promise<Result<unknown>>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState(String(paiseToRupees(refundablePaise)));
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(today);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await submit({
        orgSlug,
        settlementId,
        amountPaise: Math.round(Number(amount) * 100),
        method,
        ...(reference ? { reference } : {}),
        paidOn,
        idempotencyKey: key,
      });
      if (result.ok) {
        toast({ title: "Refund recorded." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex max-w-md flex-col gap-4">
      <FormAlert message={errors._form ?? errors.settlementId ?? errors.idempotencyKey} />
      <p className="text-muted-foreground">
        Refundable balance: <strong>{formatPaise(refundablePaise)}</strong>. Record the full amount
        once it has been paid out.
      </p>
      <TextField
        label="Amount (₹)"
        name="amount"
        inputMode="decimal"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        error={errors.amountPaise}
      />
      <SelectField
        label="Paid by"
        options={METHODS}
        value={method}
        onChange={(event) => setMethod(event.target.value)}
        error={errors.method}
      />
      <TextField
        label={method === "cash" ? "Reference (optional)" : "Reference"}
        name="reference"
        value={reference}
        maxLength={100}
        onChange={(event) => setReference(event.target.value)}
        error={errors.reference}
      />
      <TextField
        label="Paid on"
        type="date"
        name="paidOn"
        max={today}
        value={paidOn}
        onChange={(event) => setPaidOn(event.target.value)}
        error={errors.paidOn}
      />
      <div>
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Recording…" : "Record refund"}
        </Button>
      </div>
    </form>
  );
}
