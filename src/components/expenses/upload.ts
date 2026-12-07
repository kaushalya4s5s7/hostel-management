import type { Result } from "@/server/errors";

export const RECEIPT_ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";
const TYPES = new Set(RECEIPT_ACCEPT.split(","));

export interface ReceiptActions {
  request: (
    input: Record<string, unknown>,
  ) => Promise<
    Result<{ documentId: string; upload: { url: string; fields: Record<string, string> } }>
  >;
  confirm: (input: Record<string, unknown>) => Promise<Result<{ documentId: string }>>;
}

/**
 * The browser's part of a receipt upload: checks the type and size (the server checks again),
 * asks for a presigned POST, sends the file straight to storage, then confirms. Returns an error
 * message, or null when the receipt is attached.
 */
export async function uploadReceipt(
  file: File,
  expenseId: string,
  orgSlug: string,
  maxBytes: number,
  actions: ReceiptActions,
): Promise<string | null> {
  if (!TYPES.has(file.type)) return "Upload a JPEG, PNG, WebP or PDF file.";
  if (file.size < 1) return "That file is empty.";
  if (file.size > maxBytes) {
    return `That file is too large. The limit is ${Math.floor(maxBytes / 1_048_576)} MB.`;
  }
  try {
    const requested = await actions.request({
      orgSlug,
      expenseId,
      fileName: file.name,
      contentType: file.type,
      sizeBytes: file.size,
    });
    if (!requested.ok) return requested.error.message;
    const form = new FormData();
    for (const [key, value] of Object.entries(requested.data.upload.fields))
      form.append(key, value);
    form.append("file", file);
    const stored = await fetch(requested.data.upload.url, { method: "POST", body: form });
    if (!stored.ok) return "The upload didn't go through. Please try again.";
    const confirmed = await actions.confirm({ orgSlug, documentId: requested.data.documentId });
    return confirmed.ok ? null : confirmed.error.message;
  } catch {
    return "The upload didn't go through. Please try again.";
  }
}
