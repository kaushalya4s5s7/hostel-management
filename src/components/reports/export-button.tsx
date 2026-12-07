"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SELECT_CLASS } from "./property-select";
import type { Result } from "@/server/errors";

const FORMATS = [
  { value: "csv", label: "CSV" },
  { value: "xlsx", label: "Excel" },
  { value: "pdf", label: "PDF" },
] as const;

/**
 * "Export" on a report list: pick CSV, Excel or PDF and the file is prepared in the background
 * with the list's current filters (see Your exports). One idempotency key per request, so a
 * double click asks once; the button is disabled while pending and the result is announced.
 */
export function ExportButton({
  orgSlug,
  report,
  filters,
  request,
}: {
  orgSlug: string;
  report: string;
  /** The list's filter values (never `page`). */
  filters: Record<string, string | number | undefined>;
  request: (input: Record<string, unknown>) => Promise<Result<{ exportId: string }>>;
}) {
  const [format, setFormat] = useState<string>("csv");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function onClick() {
    if (pending) return;
    setMessage(null);
    startTransition(async () => {
      const clean = Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value !== undefined && value !== ""),
      );
      const result = await request({
        orgSlug,
        report,
        format,
        filters: clean,
        idempotencyKey: key,
      });
      if (result.ok) {
        setKey(crypto.randomUUID());
        setMessage({ ok: true, text: "Preparing your file." });
        return;
      }
      setMessage({ ok: false, text: result.error.message });
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`export-format-${report}`}>Export as</Label>
          <select
            id={`export-format-${report}`}
            value={format}
            onChange={(event) => setFormat(event.target.value)}
            className={`${SELECT_CLASS} w-32`}
          >
            {FORMATS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <Button type="button" variant="secondary" disabled={pending} onClick={onClick}>
          {pending ? "Exporting…" : "Export"}
        </Button>
      </div>
      <p
        aria-live="polite"
        role={message && !message.ok ? "alert" : undefined}
        className={`text-sm ${message?.ok === false ? "text-destructive" : "text-muted-foreground"}`}
      >
        {message ? message.text : ""}
        {message?.ok ? (
          <>
            {" "}
            <Link
              href={`/o/${orgSlug}/reports/exports`}
              className="font-medium text-primary underline underline-offset-4"
            >
              See Your exports
            </Link>
          </>
        ) : null}
      </p>
    </div>
  );
}
