"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { IMPORT_KIND_LABELS, type ImportKind } from "@/lib/imports/fields";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

const SELECT_CLASS =
  "h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 md:text-sm";

interface Ticket {
  batchId: string;
  upload: { url: string; fields: Record<string, string> };
}
const CSV_TYPE = "text/csv";
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The type the browser should declare for a file: by its extension, since browsers differ. */
function declaredType(file: File): string | null {
  const name = file.name.toLowerCase();
  if (name.endsWith(".xlsx")) return XLSX_TYPE;
  if (name.endsWith(".csv")) return CSV_TYPE;
  return null;
}

/**
 * Starts an import: the kind, the property and the file. It checks the type and size in the
 * browser (the server checks again), asks for a presigned POST, sends the file straight to
 * storage, then confirms and opens the batch. Errors show next to their field and the input is
 * kept; the button is disabled while the upload runs.
 */
export function NewImportForm({
  orgSlug,
  kinds,
  properties,
  maxBytes,
  request,
  confirm,
}: {
  orgSlug: string;
  kinds: readonly ImportKind[];
  properties: readonly { id: string; name: string }[];
  maxBytes: number;
  request: (input: Record<string, unknown>) => Promise<Result<Ticket>>;
  confirm: (input: Record<string, unknown>) => Promise<Result<{ batchId: string }>>;
}) {
  const router = useRouter();
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<ImportKind>(kinds[0]!);
  const [propertyId, setPropertyId] = useState(properties[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ file?: string; form?: string }>({});

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const chosen = file.current?.files?.[0];
    if (!chosen) return setErrors({ file: "Choose a file." });
    const contentType = declaredType(chosen);
    if (!contentType) return setErrors({ file: "Upload a .csv or .xlsx file." });
    if (chosen.size < 1) return setErrors({ file: "That file is empty." });
    if (chosen.size > maxBytes) {
      return setErrors({
        file: `That file is too large. The limit is ${Math.floor(maxBytes / 1_048_576)} MB.`,
      });
    }
    setBusy(true);
    setErrors({});
    try {
      const ticket = await request({
        orgSlug,
        kind,
        propertyId,
        fileName: chosen.name,
        contentType,
        sizeBytes: chosen.size,
      });
      if (!ticket.ok) {
        const message = ticket.error.fieldErrors?.contentType?.[0] ?? ticket.error.message;
        return setErrors(
          ticket.error.code === "VALIDATION_FAILED" ? { form: message } : { file: message },
        );
      }
      const form = new FormData();
      for (const [key, value] of Object.entries(ticket.data.upload.fields)) form.append(key, value);
      form.append("file", chosen);
      const stored = await fetch(ticket.data.upload.url, { method: "POST", body: form });
      if (!stored.ok) return setErrors({ file: "The upload didn't go through. Please try again." });
      const confirmed = await confirm({ orgSlug, batchId: ticket.data.batchId });
      if (!confirmed.ok) return setErrors({ file: confirmed.error.message });
      router.push(`/o/${orgSlug}/imports/${confirmed.data.batchId}`);
    } catch {
      setErrors({ file: "The upload didn't go through. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex max-w-xl flex-col gap-6" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-kind`}>What are you importing?</Label>
        <select
          id={`${id}-kind`}
          value={kind}
          disabled={busy}
          onChange={(event) => setKind(event.target.value as ImportKind)}
          className={SELECT_CLASS}
        >
          {kinds.map((value) => (
            <option key={value} value={value}>
              {IMPORT_KIND_LABELS[value]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-property`}>Property</Label>
        <select
          id={`${id}-property`}
          value={propertyId}
          disabled={busy}
          onChange={(event) => setPropertyId(event.target.value)}
          className={SELECT_CLASS}
        >
          {properties.map((property) => (
            <option key={property.id} value={property.id}>
              {property.name}
            </option>
          ))}
        </select>
      </div>
      <p className="text-sm text-muted-foreground">
        Start from the template:{" "}
        <a
          className="font-medium text-primary underline-offset-4 hover:underline"
          href={`/api/import-templates/${kind}?format=csv&org=${orgSlug}`}
        >
          CSV
        </a>{" "}
        or{" "}
        <a
          className="font-medium text-primary underline-offset-4 hover:underline"
          href={`/api/import-templates/${kind}?format=xlsx&org=${orgSlug}`}
        >
          Excel
        </a>
        .
      </p>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-file`}>File (.csv or .xlsx)</Label>
        <input
          ref={file}
          id={`${id}-file`}
          type="file"
          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={busy}
          aria-invalid={errors.file ? true : undefined}
          aria-describedby={errors.file ? `${id}-file-error` : undefined}
          className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-full file:border-0 file:bg-secondary file:px-4 file:text-sm file:font-medium"
        />
        {errors.file ? (
          <p id={`${id}-file-error`} role="alert" className="text-sm text-destructive">
            {errors.file}
          </p>
        ) : null}
      </div>
      {errors.form ? (
        <p role="alert" className="text-sm text-destructive">
          {errors.form}
        </p>
      ) : null}
      <div aria-live="polite" className="text-sm text-muted-foreground">
        {busy ? "Uploading…" : null}
      </div>
      <Button type="submit" disabled={busy || properties.length === 0} className="self-start">
        Upload and continue
      </Button>
    </form>
  );
}
