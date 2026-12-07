"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { paiseFromRupees } from "@/lib/billing/charges";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import {
  FIELD_CLASS,
  FormAlert,
  SelectField,
  focusFirstProblem,
  messagesOf,
} from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { RECEIPT_ACCEPT, uploadReceipt, type ReceiptActions } from "./upload";

interface Option {
  value: string;
  label: string;
}

/**
 * The expense form (F11.1): property, category, vendor, amount in rupees (sent as paise), date,
 * how it was paid, an optional note and an optional receipt. One idempotency key per form, so a
 * double click records one expense. If the receipt fails to upload the expense stays recorded
 * and the message says where to add it. Errors sit next to their field.
 */
export function ExpenseForm({
  orgSlug,
  properties,
  categories,
  modes,
  today,
  maxBytes,
  record,
  receipt,
}: {
  orgSlug: string;
  properties: readonly Option[];
  categories: readonly Option[];
  modes: readonly Option[];
  today: string;
  maxBytes: number;
  record: (input: Record<string, unknown>) => Promise<Result<{ expenseId: string }>>;
  receipt: ReceiptActions;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [propertyId, setPropertyId] = useState(properties.length === 1 ? properties[0]!.value : "");
  const [category, setCategory] = useState("");
  const [mode, setMode] = useState("cash");
  const [vendor, setVendor] = useState("");
  const [rupees, setRupees] = useState("");
  const [spentOn, setSpentOn] = useState(today);
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await record({
        orgSlug,
        propertyId,
        category,
        vendor,
        amountPaise: paiseFromRupees(rupees),
        spentOn,
        mode,
        description,
        idempotencyKey: key,
      });
      if (!result.ok) {
        const messages = messagesOf(result);
        if (messages.amountPaise) messages.rupees = messages.amountPaise;
        setErrors(messages);
        focusFirstProblem(formRef.current);
        return;
      }
      setErrors({});
      let failure: string | null = null;
      if (file) {
        failure = await uploadReceipt(file, result.data.expenseId, orgSlug, maxBytes, receipt);
      }
      toast({
        title: failure
          ? "Expense recorded, but the receipt was not attached."
          : "Expense recorded.",
        ...(failure ? { description: `${failure} Add it from the list.` } : {}),
      });
      router.push(`/o/${orgSlug}/expenses`);
      router.refresh();
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <FormAlert message={errors._form} />
      <SelectField
        label="Property"
        name="propertyId"
        value={propertyId}
        onChange={(event) => setPropertyId(event.target.value)}
        placeholder="Choose a property"
        options={properties}
        error={errors.propertyId}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="Category"
          name="category"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          placeholder="Choose a category"
          options={categories}
          error={errors.category}
        />
        <SelectField
          label="Paid by"
          name="mode"
          value={mode}
          onChange={(event) => setMode(event.target.value)}
          options={modes}
          error={errors.mode}
        />
      </div>
      <TextField
        label="Vendor"
        name="vendor"
        value={vendor}
        onChange={(event) => setVendor(event.target.value)}
        error={errors.vendor}
        maxLength={120}
        autoComplete="off"
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Amount (₹)"
          name="rupees"
          inputMode="decimal"
          value={rupees}
          onChange={(event) => setRupees(event.target.value)}
          error={errors.rupees}
          autoComplete="off"
        />
        <TextField
          label="Date spent"
          name="spentOn"
          type="date"
          max={today}
          min="2000-01-01"
          value={spentOn}
          onChange={(event) => setSpentOn(event.target.value)}
          error={errors.spentOn}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="description">Note (optional)</Label>
        <textarea
          id="description"
          name="description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={3}
          maxLength={500}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? "description-error" : undefined}
          className={`${FIELD_CLASS} h-auto py-2`}
        />
        {errors.description ? (
          <p id="description-error" className="text-sm text-destructive">
            {errors.description}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="receipt">Receipt (optional)</Label>
        <input
          id="receipt"
          type="file"
          accept={RECEIPT_ACCEPT}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-secondary file:px-4 file:text-sm file:font-medium"
        />
        <p className="text-sm text-muted-foreground">
          A photo or PDF, up to {Math.floor(maxBytes / 1_048_576)} MB.
        </p>
      </div>
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Record expense"}
        </Button>
      </div>
    </form>
  );
}
