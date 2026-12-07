import type { Metadata } from "next";
import { FileText } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { formatInstant } from "@/lib/dates";
import { AppError } from "@/server/errors";
import { getPortalCtx } from "@/server/identity";
import {
  KIND_LABELS,
  listDocuments,
  ownResidentId,
  type DocumentSummary,
} from "@/server/residents";

export async function generateMetadata(): Promise<Metadata> {
  await getPortalCtx();
  return { title: "Documents" };
}

/** The status in words, never colour alone (spec: "Verified", "Rejected: <reason>", "Waiting for review"). */
function statusText(doc: DocumentSummary): string {
  if (doc.review) {
    switch (doc.review.status) {
      case "verified":
        return "Verified";
      case "rejected":
        return doc.review.reason ? `Rejected: ${doc.review.reason}` : "Rejected";
      case "replaced":
        return "Replaced by a newer upload";
      case "pending":
        return "Waiting for review";
    }
  }
  if (doc.status === "verified") return "Verified";
  if (doc.status === "rejected") return "Rejected";
  return "Uploaded";
}

const linkClass =
  "inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline";

/**
 * Documents (F15.1 agreements, A143 [added]): the resident's own agreement, ID proof and photo
 * with their status and a download that goes through the authorised, 60 second route. Links to
 * the money records sit below; feature 7 adds the settlement statement here.
 */
export default async function PortalDocumentsPage() {
  const ctx = await getPortalCtx();
  const documents = await ownResidentId(ctx)
    .then((residentId) => listDocuments(ctx, { residentId }))
    .catch((error: unknown) => {
      if (error instanceof AppError && error.code === "NOT_FOUND") return [];
      throw error;
    });
  return (
    <>
      <PageHeader title="Documents" />
      <div className="mt-6 flex flex-col gap-6">
        {documents.length === 0 ? (
          <EmptyState icon={<FileText />} title="No documents yet">
            Your documents will appear here after registration.
          </EmptyState>
        ) : (
          <ul className="flex flex-col gap-3">
            {documents.map((doc) => (
              <li key={doc.id} className="rounded-panel border bg-card p-4">
                <p className="font-medium">{KIND_LABELS[doc.kind]}</p>
                <p className="text-sm break-words text-muted-foreground">{doc.fileName}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {doc.uploadedAt ? `Uploaded ${formatInstant(doc.uploadedAt)}` : "Uploaded"}
                </p>
                <p className="mt-1 text-sm">
                  <span className="sr-only">Status: </span>
                  {statusText(doc)}
                </p>
                {doc.canDownload ? (
                  <a
                    href={`/api/documents/${doc.id}?org=${encodeURIComponent(ctx.orgSlug)}`}
                    className={linkClass}
                  >
                    Download<span className="sr-only"> {KIND_LABELS[doc.kind]}</span>
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <section aria-labelledby="records">
          <h2 id="records" className="font-heading text-xl font-semibold">
            Your money records
          </h2>
          <ul className="mt-2 flex flex-col">
            <li>
              <Link href="/portal/invoices" className={linkClass}>
                Invoices
              </Link>
            </li>
          </ul>
        </section>
      </div>
    </>
  );
}
