"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import type { Result } from "@/server/errors";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

const ACCEPT = "image/jpeg,image/png,image/webp";
const TYPES = new Set(ACCEPT.split(","));

interface UploadTicketView {
  documentId: string;
  upload: { url: string; fields: Record<string, string> };
}

export interface PhotoRow {
  id: string;
  uploadedAt: string | null;
}

/**
 * The photos of a ticket (F12.1): links to the authorised download (`/api/ticket-photos/:id`,
 * which redirects to a 60 second attachment URL; no inline thumbnails, the page's CSP allows
 * images only from the app itself) and, while the ticket is not closed, one upload control.
 * Checks the type and size in the browser (the server checks again), asks for a presigned POST,
 * sends the file straight to storage, then confirms. The actions are the page's own, so the
 * same panel serves the staff detail and the portal.
 */
export function PhotosPanel({
  orgSlug,
  ticketId,
  photos,
  canAdd,
  maxBytes,
  maxPhotos,
  extra,
  request,
  confirm,
}: {
  orgSlug: string;
  ticketId: string;
  photos: PhotoRow[];
  canAdd: boolean;
  maxBytes: number;
  maxPhotos: number;
  /** Extra action input (the staff page's organisation slug). */
  extra?: Record<string, unknown>;
  request: (input: Record<string, unknown>) => Promise<Result<UploadTicketView>>;
  confirm: (input: Record<string, unknown>) => Promise<Result<{ documentId: string }>>;
}) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const full = photos.length >= maxPhotos;

  async function send(file: File) {
    if (!TYPES.has(file.type)) return setError("Upload a JPEG, PNG or WebP photo.");
    if (file.size < 1) return setError("That file is empty.");
    if (file.size > maxBytes) {
      return setError(
        `That photo is too large. The limit is ${Math.floor(maxBytes / 1_048_576)} MB.`,
      );
    }
    setBusy(true);
    setError(null);
    try {
      const ticket = await request({
        ...extra,
        ticketId,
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
      toast({ title: "Photo added." });
      router.refresh();
    } catch {
      setError("The upload didn't go through. Please try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <section aria-labelledby={`${id}-title`} className="mt-8">
      <h2 id={`${id}-title`} className="font-heading text-xl font-semibold">
        Photos
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {photos.length} of {maxPhotos} photos. JPEG, PNG or WebP.
      </p>
      {photos.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-1">
          {photos.map((photo, index) => (
            <li key={photo.id}>
              <a
                href={`/api/ticket-photos/${photo.id}?org=${encodeURIComponent(orgSlug)}`}
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
              >
                Photo {index + 1}
                <span className="sr-only"> (downloads the file)</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {canAdd && !full ? (
        <div className="mt-3 flex flex-col gap-2">
          <Label htmlFor={id}>Add a photo</Label>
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
            className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-secondary file:px-4 file:text-sm file:font-medium"
          />
          {busy ? <p className="text-sm text-muted-foreground">Uploading…</p> : null}
          {error ? (
            <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
