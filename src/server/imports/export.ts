import type { ExportEntry } from "../export/types";

/**
 * The import tables' export entries (spec bulk-import, ADR-024). A batch exports its metadata
 * (kind, property, file name, hash, status, counts, provenance); its storage key is internal and
 * omitted. A row exports its outcome and errors; the raw cell values and the normalised values
 * are omitted (the records they created are in their own files, and the values are personal
 * data). Purge anonymises the raw values and the error texts (which can name people), and
 * deletes the batch files that are still stored.
 */
export const IMPORTS_EXPORT: readonly ExportEntry[] = [
  {
    table: "import_batches",
    file: "import_batches.csv",
    columns: [
      "id",
      "org_id",
      "property_id",
      "kind",
      "status",
      "file_name",
      "content_type",
      "size_bytes",
      "file_sha256",
      "headers",
      "mapping",
      "cutover_date",
      "source",
      "note",
      "row_count",
      "counts",
      "cursor_row",
      "control_count",
      "control_total_paise",
      "last_error",
      "created_by",
      "created_role",
      "created_at",
      "commit_started_at",
      "committed_at",
    ],
    omit: {
      storage_key: "Internal location of the file: never exported, and meaningless after purge.",
      job_id: "Points at an outbox job, and jobs are not exported: a dangling internal id.",
    },
    orderBy: ["id"],
    personal: ["file_name", "source", "note"],
    purge: {
      kind: "anonymise",
      set: { file_name: "Deleted file", source: null, note: null },
    },
  },
  {
    table: "import_rows",
    file: "import_rows.csv",
    columns: [
      "id",
      "org_id",
      "batch_id",
      "row_number",
      "outcome",
      "errors",
      "resolution",
      "target_id",
      "committed_at",
    ],
    omit: {
      data: "The raw cells of the file: personal data. The records they created are exported in their own files.",
      norm: "The normalised cells of the file: personal data, like the raw ones.",
    },
    orderBy: ["id"],
    personal: ["data", "norm", "errors"],
    purge: {
      kind: "anonymise",
      set: { data: "{}", norm: null, errors: "[]" },
    },
  },
];
