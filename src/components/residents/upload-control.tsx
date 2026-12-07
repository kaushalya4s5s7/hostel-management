"use client";

import { useId, useRef, useState } from "react";
import type { Result } from "@/server/errors";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
const TYPES = new Set(ACCEPT.split(","));

export interface UploadTicketView {
  documentId: string;
  upload: { url: string; fields: Record<string, string> };
}

/**
 * One file upload: checks the type and size in the browser (the server checks again), asks for
 * a presigned POST, sends the file straight to storage, then confirms. Errors show next to the
 * field. `request` and `confirm` are the page's server actions, so the same control serves the
 * staff panel and the resident's onboarding.
 */
export function UploadControl({
  label,
  kind,
  residentId,
  maxBytes,
  extra,
  request,
  confirm,
  onUploaded,
}: {
  label: string;
  kind: string;
  residentId: string;
  maxBytes: number;
  /** Extra action input (the staff panel's organisation slug). */
  extra?: Record<string, unknown>;
  request: (input: Record<string, unknown>) => Promise<Result<UploadTicketView>>;
  confirm: (input: Record<string, unknown>) => Promise<Result<{ documentId: string }>>;
  onUploaded: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(file: File) {
    if (!TYPES.has(file.type)) return setError("Upload a PDF, JPEG, PNG or WebP file.");
    if (file.size < 1) return setError("That file is empty.");
    if (file.size > maxBytes) {
      return setError(
        `That file is too large. The limit is ${Math.floor(maxBytes / 1_048_576)} MB.`,
      );
    }
    setBusy(true);
    setError(null);
    try {
      const ticket = await request({
        ...extra,
        residentId,
        kind,
        fileName: file.name,
        contentType: file.type,
        sizeBytes: file.size,
      });
      if (!ticket.ok) return setError(ticket.error.message);
      const form = new FormData();
      for (const [key, value] of Object.entries(ticket.data.upload.fields)) form.append(key, value);
      form.append("file", file);
      const stored = await fetch(ticket.data.upload.url, { method: "POST", body: form });
      if (!stored.ok) return setError("The upload didn't go through. Please try again.");
      const confirmed = await confirm({ ...extra, documentId: ticket.data.documentId });
      if (!confirmed.ok) return setError(confirmed.error.message);
      toast({ title: `${label} uploaded.` });
      onUploaded();
    } catch {
      setError("The upload didn't go through. Please try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <input
        ref={input}
        id={id}
        type="file"
        accept={ACCEPT}
        disabled={busy}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void send(file);
        }}
        className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-full file:border-0 file:bg-secondary file:px-4 file:text-sm file:font-medium"
      />
      {busy ? <p className="text-sm text-muted-foreground">Uploading…</p> : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {error && !busy ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => input.current?.click()}
        >
          Choose another file
        </Button>
      ) : null}
    </div>
  );
}
