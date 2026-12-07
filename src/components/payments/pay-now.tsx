"use client";

import { useState, useTransition, type FormEvent } from "react";
import { paiseFromRupees } from "@/lib/billing/charges";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/stays";
import type { PayableInvoice, StartedOnlinePayment } from "@/server/payments";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FormAlert, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";

/**
 * "Pay now" (F8.1): the resident ticks the invoices to pay (all by default), optionally types a
 * smaller amount, and is taken to the provider's checkout. The client navigates with
 * `window.location.assign`: the CSP's `form-action 'self'` blocks a form redirect to the
 * provider. One idempotency key per form; the button is disabled while pending.
 */
export function PayNow({
  invoices,
  initialInvoiceId,
  start,
}: {
  invoices: readonly PayableInvoice[];
  initialInvoiceId?: string;
  start: (input: Record<string, unknown>) => Promise<Result<StartedOnlinePayment>>;
}) {
  const [key] = useState(() => crypto.randomUUID());
  const first = invoices.find((i) => i.id === initialInvoiceId) ?? invoices[0];
  const [picked, setPicked] = useState<string[]>(
    initialInvoiceId && first
      ? [first.id]
      : invoices.filter((i) => i.propertyId === first?.propertyId).map((i) => i.id),
  );
  const [rupees, setRupees] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  if (invoices.length === 0) return null;
  const due = invoices.filter((i) => picked.includes(i.id)).reduce((sum, i) => sum + i.duePaise, 0);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const amount = rupees.trim() ? paiseFromRupees(rupees) : undefined;
      const result = await start({
        invoiceIds: picked,
        ...(amount !== undefined ? { amountPaise: amount } : {}),
        idempotencyKey: key,
      });
      if (result.ok) {
        window.location.assign(result.data.checkoutUrl);
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="mt-6 flex flex-col gap-4 rounded-lg border bg-card p-4"
    >
      <h2 className="font-heading text-xl font-semibold">Pay now</h2>
      <FormAlert message={errors._form ?? errors.invoiceIds} />
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm text-muted-foreground">Invoices to pay</legend>
        {invoices.map((invoice) => (
          <label key={invoice.id} className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={picked.includes(invoice.id)}
              onChange={() =>
                setPicked((current) =>
                  current.includes(invoice.id)
                    ? current.filter((id) => id !== invoice.id)
                    : [...current, invoice.id],
                )
              }
            />
            <span>
              {invoice.number}, due {formatDay(invoice.dueDate)}:{" "}
              <strong className="tabular-nums">{formatPaise(invoice.duePaise)}</strong>
            </span>
          </label>
        ))}
      </fieldset>
      <TextField
        label="Amount to pay (₹), if less than the total"
        name="amount"
        inputMode="decimal"
        autoComplete="off"
        value={rupees}
        onChange={(event) => setRupees(event.target.value)}
        error={errors.amountPaise}
        hint={`Leave blank to pay ${formatPaise(due)}.`}
      />
      <div>
        <Button type="submit" disabled={pending || picked.length === 0}>
          {pending ? "Opening checkout…" : "Pay now"}
        </Button>
      </div>
    </form>
  );
}
