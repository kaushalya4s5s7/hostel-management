"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import { paiseFromRupees } from "@/lib/billing/charges";
import { formatPaise } from "@/lib/money";
import {
  OFFLINE_METHODS,
  PAYMENT_METHOD_LABELS,
  needsReference,
  type OfflineMethod,
} from "@/lib/payments/labels";
import { formatDay } from "@/lib/stays";
import type { AllocationPreview, RecordedPayment } from "@/server/payments";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

/**
 * The record-payment form (F8.1, F9.2): the amount in rupees, how it was paid, the date and (for
 * a transfer or UPI) the reference. The resident's open invoices are listed with their amounts
 * due; ticking some applies the money to them first. The allocation preview refreshes as the
 * amount or the choice changes and shows the advance credit that will remain. One idempotency key
 * per form, so a double click records one payment.
 */
export function RecordPaymentForm({
  orgSlug,
  residentId,
  propertyId,
  today,
  initial,
  record,
  preview,
}: {
  orgSlug: string;
  residentId: string;
  propertyId: string;
  today: string;
  initial: AllocationPreview;
  record: (input: Record<string, unknown>) => Promise<Result<RecordedPayment>>;
  preview: (input: Record<string, unknown>) => Promise<Result<AllocationPreview>>;
}) {
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [rupees, setRupees] = useState("");
  const [method, setMethod] = useState<OfflineMethod>("cash");
  const [receivedOn, setReceivedOn] = useState(today);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [shown, setShown] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  const amountPaise = paiseFromRupees(rupees);

  useEffect(() => {
    let current = true;
    void preview({
      orgSlug,
      residentId,
      propertyId,
      amountPaise: amountPaise ?? 0,
      invoiceIds: picked,
    }).then((result) => {
      if (current && result.ok) setShown(result.data);
    });
    return () => {
      current = false;
    };
  }, [amountPaise, picked, orgSlug, residentId, propertyId, preview]);

  const toggle = (id: string) =>
    setPicked((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
    );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await record({
        orgSlug,
        residentId,
        propertyId,
        amountPaise,
        method,
        receivedOn,
        ...(reference.trim() ? { reference } : {}),
        ...(note.trim() ? { note } : {}),
        ...(picked.length > 0 ? { invoiceIds: picked } : {}),
        idempotencyKey: key,
      });
      if (result.ok) {
        toast({ title: `Payment ${result.data.receiptNumber} recorded.` });
        router.push(`/o/${orgSlug}/payments/${result.data.paymentId}`);
        return;
      }
      setErrors(messagesOf(result));
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <FormAlert message={errors._form ?? errors.residentId ?? errors.invoiceIds} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Amount (₹)"
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          value={rupees}
          onChange={(event) => setRupees(event.target.value)}
          error={errors.amountPaise}
        />
        <SelectField
          label="Paid by"
          name="method"
          value={method}
          onChange={(event) => setMethod(event.target.value as OfflineMethod)}
          options={OFFLINE_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))}
          error={errors.method}
        />
        <TextField
          label="Received on"
          name="receivedOn"
          type="date"
          max={today}
          value={receivedOn}
          onChange={(event) => setReceivedOn(event.target.value)}
          error={errors.receivedOn}
        />
        {needsReference(method) ? (
          <TextField
            label="Transaction reference (UTR)"
            name="reference"
            autoComplete="off"
            maxLength={64}
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            error={errors.reference}
          />
        ) : null}
      </div>
      <TextField
        label="Note (optional)"
        name="note"
        maxLength={500}
        autoComplete="off"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        error={errors.note}
      />

      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium">Apply to</legend>
        {shown.openInvoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No invoice is open for this resident here. The whole amount will wait as advance credit
            and be used on their next invoice.
          </p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Without a choice the oldest due invoice is paid first. Tick invoices to pay them
              first.
            </p>
            <ul className="flex flex-col gap-2">
              {shown.openInvoices.map((invoice) => (
                <li
                  key={invoice.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-2 text-sm"
                >
                  <label className="flex min-h-11 items-center gap-3">
                    <input
                      type="checkbox"
                      className="size-5"
                      checked={picked.includes(invoice.id)}
                      onChange={() => toggle(invoice.id)}
                    />
                    <span>
                      <span className="font-medium">{invoice.number}</span>, due{" "}
                      {formatDay(invoice.dueDate)}
                    </span>
                  </label>
                  <span className="tabular-nums">
                    {formatPaise(invoice.duePaise)} due
                    {invoice.allocatedNowPaise > 0 ? (
                      <strong className="ml-3">
                        pays {formatPaise(invoice.allocatedNowPaise)}
                      </strong>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        <p aria-live="polite" className="text-sm font-medium tabular-nums">
          {shown.creditPaise > 0
            ? `Advance credit that will remain: ${formatPaise(shown.creditPaise)}`
            : "No advance credit will remain."}
        </p>
      </fieldset>

      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Recording…" : "Record payment"}
        </Button>
      </div>
    </form>
  );
}
