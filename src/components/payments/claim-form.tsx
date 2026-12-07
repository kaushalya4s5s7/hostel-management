"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { paiseFromRupees } from "@/lib/billing/charges";
import { needsReference } from "@/lib/payments/labels";
import type { ProofUpload, SubmittedClaim } from "@/server/payments";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import { FormAlert, SelectField, messagesOf } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
const TYPES = new Set(ACCEPT.split(","));
const METHODS = [
  { value: "upi_offline", label: "UPI (paid directly)" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "cash", label: "Cash" },
];

/**
 * "I paid another way" (F8.2): the resident reports a payment with a proof file (a screenshot or
 * PDF). The file goes straight to storage through a presigned POST, is confirmed, and then the
 * claim is submitted; staff review it. One idempotency key per form.
 */
export function ClaimForm({
  today,
  maxBytes,
  requestUpload,
  confirmUpload,
  submit,
}: {
  today: string;
  maxBytes: number;
  requestUpload: (input: Record<string, unknown>) => Promise<Result<ProofUpload>>;
  confirmUpload: (input: Record<string, unknown>) => Promise<Result<{ documentId: string }>>;
  submit: (input: Record<string, unknown>) => Promise<Result<SubmittedClaim>>;
}) {
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const file = useRef<HTMLInputElement>(null);
  const [rupees, setRupees] = useState("");
  const [method, setMethod] = useState("upi_offline");
  const [paidOn, setPaidOn] = useState(today);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const chosen = file.current?.files?.[0];
      if (!chosen) return setErrors({ proofDocumentId: "Attach a proof of payment." });
      if (!TYPES.has(chosen.type))
        return setErrors({ proofDocumentId: "Upload a PDF, JPEG, PNG or WebP file." });
      if (chosen.size > maxBytes) {
        return setErrors({
          proofDocumentId: `That file is too large. The limit is ${Math.floor(maxBytes / 1_048_576)} MB.`,
        });
      }
      try {
        const ticket = await requestUpload({
          fileName: chosen.name,
          contentType: chosen.type,
          sizeBytes: chosen.size,
        });
        if (!ticket.ok) return setErrors({ proofDocumentId: ticket.error.message });
        const form = new FormData();
        for (const [name, value] of Object.entries(ticket.data.upload.fields))
          form.append(name, value);
        form.append("file", chosen);
        const stored = await fetch(ticket.data.upload.url, { method: "POST", body: form });
        if (!stored.ok)
          return setErrors({ proofDocumentId: "The upload didn't go through. Please try again." });
        const confirmed = await confirmUpload({ documentId: ticket.data.documentId });
        if (!confirmed.ok) return setErrors({ proofDocumentId: confirmed.error.message });
        const result = await submit({
          amountPaise: paiseFromRupees(rupees),
          method,
          paidOn,
          ...(reference.trim() ? { reference } : {}),
          ...(note.trim() ? { note } : {}),
          proofDocumentId: ticket.data.documentId,
          idempotencyKey: key,
        });
        if (result.ok) {
          toast({ title: "Sent for review." });
          setErrors({});
          router.refresh();
          return;
        }
        setErrors(messagesOf(result));
      } catch {
        setErrors({ _form: "The upload didn't go through. Please try again." });
      }
    });
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="mt-6 flex flex-col gap-4 rounded-lg border bg-card p-4"
    >
      <h2 className="font-heading text-xl font-semibold">I paid another way</h2>
      <p className="text-sm text-muted-foreground">
        Paid your hostel directly? Tell us and attach the proof. They will check it.
      </p>
      <FormAlert message={errors._form} />
      <TextField
        label="Amount (₹)"
        name="claim-amount"
        inputMode="decimal"
        autoComplete="off"
        value={rupees}
        onChange={(e) => setRupees(e.target.value)}
        error={errors.amountPaise}
      />
      <SelectField
        label="How you paid"
        name="claim-method"
        value={method}
        onChange={(e) => setMethod(e.target.value)}
        options={METHODS}
        error={errors.method}
      />
      <TextField
        label="Date you paid"
        name="claim-paid-on"
        type="date"
        max={today}
        value={paidOn}
        onChange={(e) => setPaidOn(e.target.value)}
        error={errors.paidOn}
      />
      {needsReference(method) ? (
        <TextField
          label="Transaction reference (UTR)"
          name="claim-reference"
          autoComplete="off"
          maxLength={64}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          error={errors.reference}
        />
      ) : null}
      <TextField
        label="Note (optional)"
        name="claim-note"
        maxLength={500}
        autoComplete="off"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        error={errors.note}
      />
      <div className="flex flex-col gap-2">
        <Label htmlFor="claim-proof">Proof of payment</Label>
        <input
          ref={file}
          id="claim-proof"
          type="file"
          accept={ACCEPT}
          disabled={pending}
          aria-invalid={errors.proofDocumentId ? true : undefined}
          aria-describedby={errors.proofDocumentId ? "claim-proof-error" : undefined}
          className="text-sm"
        />
        {errors.proofDocumentId ? (
          <p id="claim-proof-error" className="text-sm text-destructive">
            {errors.proofDocumentId}
          </p>
        ) : null}
      </div>
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send for review"}
        </Button>
      </div>
    </form>
  );
}
