/*
 * Private file storage (ADR-011). Two backends behind one interface: S3 in production, a local
 * folder in development and test. The bytes of a document never pass through a page or action:
 * the browser uploads with a presigned POST and downloads through a short-lived presigned GET.
 * A file name is never part of a storage key, so a key can't be guessed from a person's data.
 */

/** A presigned POST: the browser sends `fields` and the file (`file`, last) to `url`. */
export interface PresignedUpload {
  url: string;
  fields: Record<string, string>;
}

/** What a stored object looks like from the outside: its size and its first bytes. */
export type ObjectHead = { exists: false } | { exists: true; sizeBytes: number; head: Uint8Array };

export interface FileStorage {
  /** A POST limited to exactly `key`, `contentType` and 1 to `maxBytes` bytes. */
  presignUpload(input: {
    key: string;
    contentType: string;
    maxBytes: number;
    expiresInSeconds: number;
  }): Promise<PresignedUpload>;
  /** A GET for `key` valid `expiresInSeconds`, served as an attachment under `fileName`. */
  presignDownload(input: {
    key: string;
    fileName: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<string>;
  /** The size and first `bytes` bytes of an object, read with a ranged GET. */
  readHead(key: string, bytes: number): Promise<ObjectHead>;
  /**
   * Stores `body` under `key` (server-side, for files the app made itself, such as an invoice
   * PDF), replacing what is there. The bytes of a person's upload never come this way.
   */
  putObject(input: { key: string; body: Uint8Array; contentType: string }): Promise<void>;
}
