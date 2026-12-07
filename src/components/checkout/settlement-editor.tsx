"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import {
  CHECKLIST_CONDITIONS,
  DEDUCTION_CATEGORIES,
  DEDUCTION_CATEGORY_LABELS,
  MAX_CHECKLIST_ITEMS,
  MAX_DEDUCTIONS,
  type ChecklistCondition,
  type DeductionCategory,
} from "@/lib/settlement";
import { formatPaise, paiseToRupees, rupeesToPaise } from "@/lib/money";
import type { Result } from "@/server/errors";
import { TextField } from "@/components/auth/text-field";
import {
  FIELD_CLASS,
  FormAlert,
  focusFirstProblem,
  messagesOf,
} from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

interface ItemRow {
  area: string;
  condition: ChecklistCondition;
  note: string;
}
interface DeductionRow {
  category: DeductionCategory;
  description: string;
  rupees: string;
  evidenceDocumentId: string;
}

export interface EditorInitial {
  items: { area: string; condition: ChecklistCondition; note?: string }[];
  notes: string;
  deductions: {
    category: DeductionCategory;
    description: string;
    amountPaise: number;
    evidenceDocumentId: string | null;
  }[];
}

type Action = (input: Record<string, unknown>) => Promise<Result<unknown>>;

/**
 * The inspection and deductions of a settlement draft (F10.2): checklist rows, itemised
 * deductions (rupees on screen, paise on the wire), the notice-shortfall suggestion (never added
 * by itself), a reply to a dispute, and evidence uploads (saved settlement only).
 */
export function SettlementEditor({
  orgSlug,
  stayId,
  settlementId,
  initial,
  evidence,
  shortfallPaise,
  needsResponse,
  maxBytes,
  prepare,
  request,
  confirm,
}: {
  orgSlug: string;
  stayId: string;
  settlementId: string | null;
  initial: EditorInitial;
  evidence: { id: string; fileName: string }[];
  shortfallPaise: number;
  needsResponse: boolean;
  maxBytes: number;
  prepare: Action;
  request: (
    input: Record<string, unknown>,
  ) => Promise<
    Result<{ documentId: string; upload: { url: string; fields: Record<string, string> } }>
  >;
  confirm: Action;
}) {
  const router = useRouter();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [items, setItems] = useState<ItemRow[]>(
    initial.items.map((i) => ({ area: i.area, condition: i.condition, note: i.note ?? "" })),
  );
  const [notes, setNotes] = useState(initial.notes);
  const [deductions, setDeductions] = useState<DeductionRow[]>(
    initial.deductions.map((d) => ({
      category: d.category,
      description: d.description,
      rupees: String(paiseToRupees(d.amountPaise)),
      evidenceDocumentId: d.evidenceDocumentId ?? "",
    })),
  );
  const [response, setResponse] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await prepare({
        orgSlug,
        stayId,
        inspection: {
          items: items.map((i) => ({
            area: i.area,
            condition: i.condition,
            ...(i.note ? { note: i.note } : {}),
          })),
          ...(notes ? { notes } : {}),
        },
        deductions: deductions.map((d) => ({
          category: d.category,
          description: d.description,
          amountPaise: rupeesToPaise(Number(d.rupees)),
          ...(d.evidenceDocumentId ? { evidenceDocumentId: d.evidenceDocumentId } : {}),
        })),
        ...(response ? { disputeResponse: response } : {}),
      });
      if (result.ok) {
        setErrors({});
        toast({ title: "Settlement draft saved." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  async function upload(file: File) {
    if (!settlementId) return;
    setUploadError(null);
    if (file.size > maxBytes) {
      return setUploadError(
        `That file is too large. The limit is ${Math.floor(maxBytes / 1_048_576)} MB.`,
      );
    }
    try {
      const asked = await request({
        orgSlug,
        settlementId,
        fileName: file.name,
        contentType: file.type,
        sizeBytes: file.size,
      });
      if (!asked.ok) return setUploadError(asked.error.message);
      const form = new FormData();
      for (const [k, v] of Object.entries(asked.data.upload.fields)) form.append(k, v);
      form.append("file", file);
      const stored = await fetch(asked.data.upload.url, { method: "POST", body: form });
      if (!stored.ok) return setUploadError("The upload didn't go through. Please try again.");
      const done = await confirm({ orgSlug, documentId: asked.data.documentId });
      if (!done.ok) return setUploadError(done.error.message);
      toast({ title: "Evidence added." });
      router.refresh();
    } catch {
      setUploadError("The upload didn't go through. Please try again.");
    }
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <FormAlert message={errors._form ?? errors.stayId} />

      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium">Room inspection</legend>
        {items.map((item, index) => (
          <div key={index} className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto]">
            <input
              aria-label={`Area ${index + 1}`}
              value={item.area}
              maxLength={60}
              placeholder="Area (bed, window…)"
              onChange={(e) =>
                setItems(items.map((r, i) => (i === index ? { ...r, area: e.target.value } : r)))
              }
              className={FIELD_CLASS}
            />
            <select
              aria-label={`Condition ${index + 1}`}
              value={item.condition}
              onChange={(e) =>
                setItems(
                  items.map((r, i) =>
                    i === index ? { ...r, condition: e.target.value as ChecklistCondition } : r,
                  ),
                )
              }
              className={FIELD_CLASS}
            >
              {CHECKLIST_CONDITIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              aria-label={`Note ${index + 1}`}
              value={item.note}
              maxLength={300}
              placeholder="Note"
              onChange={(e) =>
                setItems(items.map((r, i) => (i === index ? { ...r, note: e.target.value } : r)))
              }
              className={FIELD_CLASS}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => setItems(items.filter((_, i) => i !== index))}
            >
              Remove<span className="sr-only"> item {index + 1}</span>
            </Button>
          </div>
        ))}
        {items.length < MAX_CHECKLIST_ITEMS ? (
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => setItems([...items, { area: "", condition: "ok", note: "" }])}
            >
              Add checklist item
            </Button>
          </div>
        ) : null}
        <Label htmlFor={`${id}-notes`}>Inspection notes</Label>
        <textarea
          id={`${id}-notes`}
          value={notes}
          maxLength={2000}
          rows={3}
          onChange={(e) => setNotes(e.target.value)}
          className={`${FIELD_CLASS} h-auto min-h-20 py-2`}
        />
        {errors.inspection ? <p className="text-sm text-destructive">{errors.inspection}</p> : null}
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium">Deductions</legend>
        {deductions.map((row, index) => (
          <div key={index} className="grid gap-2 sm:grid-cols-[10rem_1fr_7rem_10rem_auto]">
            <select
              aria-label={`Category ${index + 1}`}
              value={row.category}
              onChange={(e) =>
                setDeductions(
                  deductions.map((r, i) =>
                    i === index ? { ...r, category: e.target.value as DeductionCategory } : r,
                  ),
                )
              }
              className={FIELD_CLASS}
            >
              {DEDUCTION_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {DEDUCTION_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
            <input
              aria-label={`Description ${index + 1}`}
              value={row.description}
              maxLength={120}
              placeholder="What it is for"
              onChange={(e) =>
                setDeductions(
                  deductions.map((r, i) =>
                    i === index ? { ...r, description: e.target.value } : r,
                  ),
                )
              }
              className={FIELD_CLASS}
            />
            <input
              aria-label={`Amount in rupees ${index + 1}`}
              inputMode="decimal"
              value={row.rupees}
              placeholder="₹"
              onChange={(e) =>
                setDeductions(
                  deductions.map((r, i) => (i === index ? { ...r, rupees: e.target.value } : r)),
                )
              }
              className={FIELD_CLASS}
            />
            <select
              aria-label={`Evidence ${index + 1}`}
              value={row.evidenceDocumentId}
              onChange={(e) =>
                setDeductions(
                  deductions.map((r, i) =>
                    i === index ? { ...r, evidenceDocumentId: e.target.value } : r,
                  ),
                )
              }
              className={FIELD_CLASS}
            >
              <option value="">No evidence</option>
              {evidence.map((file) => (
                <option key={file.id} value={file.id}>
                  {file.fileName}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeductions(deductions.filter((_, i) => i !== index))}
            >
              Remove<span className="sr-only"> deduction {index + 1}</span>
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          {deductions.length < MAX_DEDUCTIONS ? (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setDeductions([
                  ...deductions,
                  { category: "damage", description: "", rupees: "", evidenceDocumentId: "" },
                ])
              }
            >
              Add deduction
            </Button>
          ) : null}
          {shortfallPaise > 0 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setDeductions([
                  ...deductions,
                  {
                    category: "notice_shortfall",
                    description: "Notice shortfall",
                    rupees: String(paiseToRupees(shortfallPaise)),
                    evidenceDocumentId: "",
                  },
                ])
              }
            >
              Add suggested notice shortfall ({formatPaise(shortfallPaise)})
            </Button>
          ) : null}
        </div>
        {errors.deductions ? <p className="text-sm text-destructive">{errors.deductions}</p> : null}
      </fieldset>

      {needsResponse ? (
        <TextField
          label="Your answer to the dispute"
          name="disputeResponse"
          value={response}
          maxLength={1000}
          onChange={(e) => setResponse(e.target.value)}
          error={errors.disputeResponse}
        />
      ) : null}

      <div>
        <Button type="submit" disabled={pending} aria-disabled={pending}>
          {pending ? "Saving…" : "Save draft"}
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-file`}>Add evidence (JPEG, PNG, WebP or PDF)</Label>
        {settlementId ? (
          <input
            id={`${id}-file`}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(file);
            }}
            className="block min-h-11 w-full text-sm"
          />
        ) : (
          <p className="text-sm text-muted-foreground">Save the draft first, then add evidence.</p>
        )}
        {uploadError ? (
          <p role="alert" className="text-sm text-destructive">
            {uploadError}
          </p>
        ) : null}
        {evidence.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm">
            {evidence.map((file) => (
              <li key={file.id}>
                <a
                  href={`/api/settlement-evidence/${file.id}?org=${encodeURIComponent(orgSlug)}`}
                  className="text-primary underline-offset-4 hover:underline"
                >
                  {file.fileName}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </form>
  );
}
