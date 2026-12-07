"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormAlert } from "@/components/inventory/form-kit";
import { Button } from "@/components/ui/button";
import type { Result } from "@/server/errors";

export interface ExportRow {
  id: string;
  status: "running" | "ready" | "failed" | "purged";
  failureReason: string | null;
  requestedAt: string;
  sizeBytes: number | null;
  rows: number | null;
  downloadable: boolean;
  expiresAt: string | null;
}

type RequestExport = (input: unknown) => Promise<
  Result<{
    exportId: string;
    status: "running" | "ready" | "failed";
    failureReason: string | null;
  }>
>;

const STATUS_TEXT: Record<ExportRow["status"], string> = {
  running: "Preparing",
  ready: "Ready",
  failed: "Failed",
  purged: "Expired",
};

const FAILURE_TEXT: Record<string, string> = {
  timeout: "It took too long. Try again, or contact support for a large organisation.",
  stale: "It was interrupted. Try again.",
};

const size = (bytes: number | null) =>
  bytes === null
    ? ""
    : bytes < 1024 * 1024
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** "Prepare export" and the list of the latest exports. */
export function ExportPanel({
  orgSlug,
  keepDays,
  maxPerDay,
  exports: rows,
  supportHref,
  submit,
}: {
  orgSlug: string;
  keepDays: number;
  maxPerDay: number;
  exports: ExportRow[];
  supportHref: string;
  submit: RequestExport;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | undefined>();
  const [tooLarge, setTooLarge] = useState(false);
  const running = rows.some((row) => row.status === "running");
  const busy = pending || running;

  function prepare() {
    if (busy) return;
    startTransition(async () => {
      const result = await submit({ orgSlug });
      setTooLarge(false);
      if (!result.ok) {
        setTooLarge(result.error.code === "TOO_MANY_ROWS");
        setMessage(result.error.message);
        return;
      }
      setMessage(
        result.data.status === "failed"
          ? (FAILURE_TEXT[result.data.failureReason ?? ""] ??
              "The export failed. Please try again.")
          : undefined,
      );
      router.refresh();
    });
  }

  const when = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });

  return (
    <section aria-labelledby="export-heading" className="rounded-panel border bg-card p-5">
      <h2 id="export-heading" className="font-heading text-xl font-semibold">
        Export your data
      </h2>
      <p className="mt-1 max-w-[60ch] text-sm text-muted-foreground">
        One zip with every record of this organisation as CSV files: residents, stays, tickets,
        support, activity and more. Documents are listed, not included. A finished export can be
        downloaded for {keepDays} days. You can prepare up to {maxPerDay} a day.
      </p>
      <div className="mt-4 flex flex-col gap-3">
        <FormAlert message={message} />
        {tooLarge ? (
          <p className="text-sm">
            <Link
              href={supportHref}
              className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
            >
              Contact support
            </Link>
          </p>
        ) : null}
        <Button
          type="button"
          onClick={prepare}
          disabled={busy}
          aria-disabled={busy}
          className="self-start"
        >
          {busy ? "Preparing… this can take up to a minute" : "Prepare export"}
        </Button>
      </div>

      <h3 className="mt-6 text-sm font-semibold">Latest exports</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">You have not prepared an export yet.</p>
      ) : (
        <ul className="mt-2 divide-y rounded-xl border">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
            >
              <span>
                <span className="font-medium">{when.format(new Date(row.requestedAt))}</span>
                <br />
                <span className="text-muted-foreground">
                  {STATUS_TEXT[row.status]}
                  {row.status === "failed" && row.failureReason
                    ? `: ${FAILURE_TEXT[row.failureReason] ?? "please try again."}`
                    : ""}
                  {row.status === "ready" && row.downloadable
                    ? ` · ${size(row.sizeBytes)} · ${row.rows?.toLocaleString("en-IN")} rows`
                    : ""}
                  {row.status === "ready" && !row.downloadable ? " · Expired" : ""}
                </span>
              </span>
              {row.downloadable ? (
                <a
                  href={`/api/org-exports/${row.id}?org=${encodeURIComponent(orgSlug)}`}
                  className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
                >
                  Download
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
