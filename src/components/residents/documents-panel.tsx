"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import type { Result } from "@/server/errors";
import { FormAlert, focusFirstProblem, messagesOf } from "@/components/inventory/form-kit";
import { UploadControl, type UploadTicketView } from "./upload-control";

export interface DocumentRow {
  id: string;
  kind: "id_proof" | "agreement" | "photo";
  status: string;
  uploadedAt: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  canDownload: boolean;
}

const KIND_LABELS = { id_proof: "ID proof", agreement: "Agreement", photo: "Photo" } as const;

function size(bytes: number): string {
  return bytes >= 1_048_576
    ? `${(bytes / 1_048_576).toFixed(1)} MB`
    : `${Math.ceil(bytes / 1024)} KB`;
}

/**
 * The documents of a resident on the staff detail page (F4.2): the list with download links,
 * uploads for those who may manage residents, and verify / reject (a reason is required) for
 * owner and admin. A download is a plain link to `/api/documents/:id`, which redirects to a
 * 60 second presigned URL.
 */
export function DocumentsPanel({
  orgSlug,
  residentId,
  documents,
  verification,
  canUpload,
  canVerify,
  maxBytes,
  actions,
}: {
  orgSlug: string;
  residentId: string;
  documents: DocumentRow[];
  verification: { status: "pending" | "verified" | "rejected"; reason: string | null };
  canUpload: boolean;
  canVerify: boolean;
  maxBytes: number;
  actions: {
    request: (input: Record<string, unknown>) => Promise<Result<UploadTicketView>>;
    confirm: (input: Record<string, unknown>) => Promise<Result<{ documentId: string }>>;
    verify: (input: Record<string, unknown>) => Promise<Result<unknown>>;
  };
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function decide(status: "verified" | "rejected", event?: FormEvent) {
    event?.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const result = await actions.verify({
        orgSlug,
        residentId,
        status,
        ...(status === "rejected" ? { reason } : {}),
      });
      if (result.ok) {
        setErrors({});
        setRejecting(false);
        setReason("");
        toast({ title: status === "verified" ? "Marked as verified." : "Marked as rejected." });
        router.refresh();
        return;
      }
      setErrors(messagesOf(result));
      focusFirstProblem(formRef.current);
    });
  }

  return (
    <section aria-labelledby="documents" className="mt-12">
      <h2 id="documents" className="font-heading text-xl font-semibold">
        Documents
      </h2>

      {documents.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">No documents uploaded yet.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {documents.map((doc) => (
            <li
              key={doc.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 text-sm"
            >
              <div className="min-w-0">
                <p className="font-medium">{KIND_LABELS[doc.kind]}</p>
                <p className="break-words text-muted-foreground">
                  {doc.fileName ?? "Only the owner or an admin can open this."}
                  {doc.sizeBytes ? ` · ${size(doc.sizeBytes)}` : ""}
                </p>
              </div>
              {doc.canDownload ? (
                <a
                  href={`/api/documents/${doc.id}?org=${encodeURIComponent(orgSlug)}`}
                  className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
                >
                  Download
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canUpload ? (
        <div className="mt-6 grid gap-5 sm:grid-cols-3">
          {(["id_proof", "agreement", "photo"] as const).map((kind) => (
            <UploadControl
              key={kind}
              label={`Upload ${KIND_LABELS[kind].toLowerCase()}`}
              kind={kind}
              residentId={residentId}
              maxBytes={maxBytes}
              extra={{ orgSlug }}
              request={actions.request}
              confirm={actions.confirm}
              onUploaded={() => router.refresh()}
            />
          ))}
        </div>
      ) : null}

      {canVerify ? (
        <form
          ref={formRef}
          onSubmit={(event) => decide("rejected", event)}
          noValidate
          className="mt-8 flex flex-col gap-3"
        >
          <FormAlert message={errors._form} />
          <h3 className="font-semibold">Verification</h3>
          <p className="text-sm text-muted-foreground">
            Status:{" "}
            <Badge variant={verification.status === "rejected" ? "destructive" : "outline"}>
              {verification.status}
            </Badge>
          </p>
          {rejecting ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="reject-reason">Reason for rejecting</Label>
              <input
                id="reject-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                aria-invalid={errors.reason ? true : undefined}
                aria-describedby={errors.reason ? "reject-reason-error" : undefined}
                className="h-11 w-full rounded-lg border border-input bg-background px-3 text-sm aria-invalid:border-destructive"
              />
              {errors.reason ? (
                <p id="reject-reason-error" className="text-sm text-destructive">
                  {errors.reason}
                </p>
              ) : null}
              <div className="flex gap-3">
                <Button type="submit" variant="destructive" disabled={pending}>
                  Reject
                </Button>
                <Button type="button" variant="ghost" onClick={() => setRejecting(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-3">
              <Button type="button" disabled={pending} onClick={() => decide("verified")}>
                Verify
              </Button>
              <Button type="button" variant="secondary" onClick={() => setRejecting(true)}>
                Reject…
              </Button>
            </div>
          )}
        </form>
      ) : null}
    </section>
  );
}
